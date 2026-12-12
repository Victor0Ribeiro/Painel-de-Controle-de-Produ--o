import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createPgliteDb } from '../server/db-pglite.ts';
import type { Db, SqlParam } from '../server/db.ts';
import { runMigrations } from '../server/migrate.ts';

/**
 * Proves a backup can be restored: loads it into a throwaway in-memory Postgres (PGlite) with the
 * migrations the backup had, checks every table's row count and every foreign key, then applies the
 * newer migrations on top. Nothing touches the real database.
 *   node scripts/restore-check.ts "C:\Users\...\Backups MRP"          (newest backup in the folder)
 *   node scripts/restore-check.ts "C:\Users\...\mrp-2026-12-13_12-00-00.json.gz"
 */

export type Dump = Record<string, Array<Record<string, unknown>>>;

export interface RestoreReport {
  tables: number;
  rows: number;
  /** Tables whose restored row count differs from the backup (should be empty). */
  mismatches: Array<{ table: string; expected: number; restored: number }>;
  /** Foreign keys with rows pointing to nothing (should be empty). */
  brokenLinks: Array<{ constraint: string; table: string; rows: number }>;
  /** Migrations newer than the backup, applied after the restore. */
  newerMigrations: string[];
}

/** Accepts both formats: { created_at, tables: {...} } (daily backup) and the plain { table: rows } dump. */
export function parseBackup(buffer: Buffer, gzipped: boolean): Dump {
  const value = JSON.parse((gzipped ? gunzipSync(buffer) : buffer).toString('utf8')) as Record<string, unknown>;
  const tables = (value.tables && typeof value.tables === 'object' ? value.tables : value) as Record<string, unknown>;
  const dump: Dump = {};
  for (const [name, rows] of Object.entries(tables)) if (Array.isArray(rows)) dump[name] = rows as Array<Record<string, unknown>>;
  return dump;
}

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

const toParam = (value: unknown): SqlParam => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return value as SqlParam;
};

async function insertRows(db: Db, table: string, rows: Array<Record<string, unknown>>): Promise<void> {
  const columns = new Set((await db.query<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'mrp' AND table_name = ?", [table],
  )).map((c) => c.column_name));
  for (const row of rows) {
    const keys = Object.keys(row).filter((k) => columns.has(k));
    if (keys.length === 0) continue;
    // OVERRIDING SYSTEM VALUE keeps the original ids even for GENERATED ALWAYS columns.
    await db.query(
      `INSERT INTO mrp.${quote(table)} (${keys.map(quote).join(', ')}) OVERRIDING SYSTEM VALUE VALUES (${keys.map(() => '?').join(', ')})`,
      keys.map((k) => toParam(row[k])),
    );
  }
}

/** Moves every id counter past the highest restored id, so new rows do not collide with restored ones. */
async function resetIdentities(db: Db): Promise<void> {
  const columns = await db.query<{ table_name: string; column_name: string }>(
    "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'mrp' AND is_identity = 'YES'",
  );
  for (const { table_name: table, column_name: column } of columns) {
    await db.query(
      `SELECT setval(pg_get_serial_sequence(?, ?), COALESCE(MAX(${quote(column)}), 0) + 1, false) FROM mrp.${quote(table)}`,
      [`mrp.${quote(table)}`, column],
    );
  }
}

/** Every foreign key of the mrp schema, with how many rows point to a missing parent. */
async function brokenForeignKeys(db: Db): Promise<RestoreReport['brokenLinks']> {
  const fks = await db.query<{ name: string; child: string; parent: string; child_cols: string[]; parent_cols: string[] }>(
    `SELECT c.conname AS name, ct.relname AS child, pt.relname AS parent,
            ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i) AS child_cols,
            ARRAY(SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.i) AS parent_cols
     FROM pg_constraint c JOIN pg_class ct ON ct.oid = c.conrelid JOIN pg_class pt ON pt.oid = c.confrelid
     JOIN pg_namespace n ON n.oid = ct.relnamespace WHERE c.contype = 'f' AND n.nspname = 'mrp'`,
  );
  const broken: RestoreReport['brokenLinks'] = [];
  for (const fk of fks) {
    const notNull = fk.child_cols.map((c) => `ch.${quote(c)} IS NOT NULL`).join(' AND ');
    const join = fk.child_cols.map((c, i) => `p.${quote(fk.parent_cols[i]!)} = ch.${quote(c)}`).join(' AND ');
    const [row] = await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM mrp.${quote(fk.child)} ch WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM mrp.${quote(fk.parent)} p WHERE ${join})`,
    );
    if (Number(row?.n) > 0) broken.push({ constraint: fk.name, table: fk.child, rows: Number(row?.n) });
  }
  return broken;
}

/** Applies only the migrations the backup had, to a fresh database (so its columns match the backup). */
async function applyBackupMigrations(db: Db, applied: string[]): Promise<void> {
  const dir = join(import.meta.dirname, '..', 'db', 'migrations');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  await db.exec('CREATE SCHEMA IF NOT EXISTS mrp; CREATE TABLE IF NOT EXISTS mrp.schema_migrations (name text PRIMARY KEY, applied_at text NOT NULL);');
  for (const file of files.filter((f) => applied.includes(f))) {
    const text = await readFile(join(dir, file), 'utf8');
    await db.tx(async (t) => {
      await t.exec(text);
      await t.query('INSERT INTO mrp.schema_migrations (name, applied_at) VALUES (?, ?)', [file, new Date().toISOString()]);
    });
  }
}

export async function restoreCheck(dump: Dump): Promise<RestoreReport> {
  const db = await createPgliteDb();
  try {
    const applied = (dump.schema_migrations ?? []).map((m) => String(m.name));
    if (applied.length === 0) throw new Error('O backup não tem a lista de migrações (schema_migrations).');
    await applyBackupMigrations(db, applied);
    const tables = Object.keys(dump).filter((t) => t !== 'schema_migrations');
    const existing = new Set((await db.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'mrp' AND table_type = 'BASE TABLE'",
    )).map((t) => t.table_name));
    const missing = tables.filter((t) => !existing.has(t));
    if (missing.length > 0) throw new Error(`Tabelas do backup que não existem nas migrações: ${missing.join(', ')}`);
    await db.tx(async (t) => {
      // Rows created by the migrations themselves (sectors, counters…) are replaced by the backup's.
      await t.exec(`TRUNCATE ${tables.map((name) => `mrp.${quote(name)}`).join(', ')} CASCADE`);
      // Load in any order: foreign keys are checked afterwards, all at once.
      await t.exec("SET LOCAL session_replication_role = 'replica'");
      for (const table of tables) await insertRows(t, table, dump[table] ?? []);
      await resetIdentities(t);
    });
    const mismatches: RestoreReport['mismatches'] = [];
    let rows = 0;
    for (const table of tables) {
      const expected = dump[table]?.length ?? 0;
      const [row] = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM mrp.${quote(table)}`);
      const restored = Number(row?.n ?? 0);
      rows += restored;
      if (restored !== expected) mismatches.push({ table, expected, restored });
    }
    const brokenLinks = await brokenForeignKeys(db);
    const newerMigrations = await runMigrations(db);
    return { tables: tables.length, rows, mismatches, brokenLinks, newerMigrations };
  } finally {
    await db.close();
  }
}

export const restoreOk = (report: RestoreReport): boolean => report.mismatches.length === 0 && report.brokenLinks.length === 0;

export function describe(report: RestoreReport): string {
  const parts = [`${report.tables} tabelas, ${report.rows} linhas restauradas`];
  if (report.mismatches.length) parts.push(`contagem diferente em ${report.mismatches.map((m) => `${m.table} (${m.restored}/${m.expected})`).join(', ')}`);
  if (report.brokenLinks.length) parts.push(`ligações quebradas: ${report.brokenLinks.map((b) => `${b.table}.${b.constraint} (${b.rows})`).join(', ')}`);
  if (report.newerMigrations.length) parts.push(`migrações novas aplicadas por cima: ${report.newerMigrations.join(', ')}`);
  return parts.join('; ');
}

/** A backup file, or the newest mrp-*.json.gz in a folder. */
async function resolveFile(path: string): Promise<string> {
  if (!(await stat(path)).isDirectory()) return path;
  const files = (await readdir(path)).filter((f) => /^mrp-.*\.json\.gz$/.test(f)).sort();
  const newest = files.at(-1);
  if (!newest) throw new Error(`Nenhum backup mrp-*.json.gz em ${path}`);
  return join(path, newest);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const target = process.argv[2];
  if (!target) {
    console.error('Informe o arquivo de backup ou a pasta dos backups.');
    process.exit(1);
  }
  const file = await resolveFile(target);
  const report = await restoreCheck(parseBackup(await readFile(file), file.endsWith('.gz')));
  console.log(`${restoreOk(report) ? 'OK' : 'FALHOU'} ${file}: ${describe(report)}`);
  process.exit(restoreOk(report) ? 0 : 1);
}
