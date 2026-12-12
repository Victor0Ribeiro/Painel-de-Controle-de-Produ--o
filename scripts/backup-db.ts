import { mkdir, readdir, rm, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createDb } from '../server/db.ts';
import { describe, restoreCheck, restoreOk, type Dump } from './restore-check.ts';

/**
 * Daily copy of every table in the mrp schema to a folder on this PC, as gzipped JSON.
 *   node --env-file=.env scripts/backup-db.ts "C:\Users\...\Backups MRP"
 * Keeps the newest KEEP_FILES copies and writes one line per run to backup.log. Each copy is then
 * restored into a throwaway in-memory database (restore-check.ts) to prove it comes back whole.
 */
const KEEP_FILES = 30;
const dest = process.argv[2];
if (!dest) {
  console.error('Informe a pasta de destino.');
  process.exit(1);
}

const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' });

async function backup(): Promise<{ summary: string; dump: Dump }> {
  await mkdir(dest, { recursive: true });
  const db = await createDb();
  try {
    const tables = await db.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'mrp' AND table_type = 'BASE TABLE' ORDER BY 1",
    );
    const dump: Dump = {};
    let rows = 0;
    for (const { table_name } of tables) {
      dump[table_name] = await db.query<Record<string, unknown>>(`SELECT * FROM mrp."${table_name.replace(/"/g, '')}"`);
      rows += dump[table_name].length;
    }
    const name = `mrp-${stamp().replace(' ', '_').replace(/:/g, '-')}.json.gz`;
    await writeFile(join(dest, name), gzipSync(JSON.stringify({ created_at: stamp(), tables: dump })));
    await prune();
    return { summary: `${name}: ${tables.length} tabelas, ${rows} linhas`, dump };
  } finally {
    await db.close();
  }
}

async function prune(): Promise<void> {
  const files = (await readdir(dest)).filter((f) => /^mrp-.*\.json\.gz$/.test(f)).sort();
  for (const old of files.slice(0, Math.max(0, files.length - KEEP_FILES))) await rm(join(dest, old));
}

try {
  const { summary, dump } = await backup();
  await appendFile(join(dest, 'backup.log'), `${stamp()} OK ${summary}\n`);
  console.log(summary);
  // The copy is already saved; a failed restore test is logged (and exits with an error) but keeps the file.
  const report = await restoreCheck(dump);
  const line = `${restoreOk(report) ? 'RESTAURACAO OK' : 'RESTAURACAO FALHOU'} ${describe(report)}`;
  await appendFile(join(dest, 'backup.log'), `${stamp()} ${line}\n`);
  console.log(line);
  if (!restoreOk(report)) process.exit(1);
} catch (err) {
  await mkdir(dest, { recursive: true });
  await appendFile(join(dest, 'backup.log'), `${stamp()} ERRO ${(err as Error).message}\n`);
  console.error('Falha no backup:', (err as Error).message);
  process.exit(1);
}
