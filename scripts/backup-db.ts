import { mkdir, readdir, rm, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createDb } from '../server/db.ts';

/**
 * Daily copy of every table in the mrp schema to a folder on this PC, as gzipped JSON.
 *   node --env-file=.env scripts/backup-db.ts "C:\Users\...\Backups MRP"
 * Keeps the newest KEEP_FILES copies and writes one line per run to backup.log.
 */
const KEEP_FILES = 30;
const dest = process.argv[2];
if (!dest) {
  console.error('Informe a pasta de destino.');
  process.exit(1);
}

const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' });

async function backup(): Promise<string> {
  await mkdir(dest, { recursive: true });
  const db = await createDb();
  try {
    const tables = await db.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'mrp' AND table_type = 'BASE TABLE' ORDER BY 1",
    );
    const dump: Record<string, unknown[]> = {};
    let rows = 0;
    for (const { table_name } of tables) {
      dump[table_name] = await db.query(`SELECT * FROM mrp."${table_name.replace(/"/g, '')}"`);
      rows += dump[table_name].length;
    }
    const name = `mrp-${stamp().replace(' ', '_').replace(/:/g, '-')}.json.gz`;
    await writeFile(join(dest, name), gzipSync(JSON.stringify({ created_at: stamp(), tables: dump })));
    await prune();
    return `${name}: ${tables.length} tabelas, ${rows} linhas`;
  } finally {
    await db.close();
  }
}

async function prune(): Promise<void> {
  const files = (await readdir(dest)).filter((f) => /^mrp-.*\.json\.gz$/.test(f)).sort();
  for (const old of files.slice(0, Math.max(0, files.length - KEEP_FILES))) await rm(join(dest, old));
}

try {
  const msg = await backup();
  await appendFile(join(dest, 'backup.log'), `${stamp()} OK ${msg}\n`);
  console.log(msg);
} catch (err) {
  await mkdir(dest, { recursive: true });
  await appendFile(join(dest, 'backup.log'), `${stamp()} ERRO ${(err as Error).message}\n`);
  console.error('Falha no backup:', (err as Error).message);
  process.exit(1);
}
