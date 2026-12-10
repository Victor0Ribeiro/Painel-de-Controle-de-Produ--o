import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDb, type Db } from './db.ts';

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'db', 'migrations');

/** Applies pending SQL files from db/migrations in name order, each in its own transaction. */
export async function runMigrations(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS mrp;
    CREATE TABLE IF NOT EXISTS mrp.schema_migrations (name text PRIMARY KEY, applied_at text NOT NULL);
  `);
  const applied = new Set((await db.query<{ name: string }>('SELECT name FROM mrp.schema_migrations')).map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const done: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const text = await readFile(join(dir, file), 'utf8');
    await db.tx(async (t) => {
      await t.exec(text);
      await t.query('INSERT INTO mrp.schema_migrations (name, applied_at) VALUES (?, ?)', [file, new Date().toISOString()]);
    });
    done.push(file);
  }
  return done;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const db = await createDb();
  try {
    const done = await runMigrations(db);
    console.log(done.length ? `Migrações aplicadas: ${done.join(', ')}` : 'Banco já está atualizado.');
  } finally {
    await db.close();
  }
}
