import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { createDb } from './db.ts';
import { runMigrations } from './migrate.ts';
import { seedIfEmpty } from './seed.ts';

/*
 * Local server (computer or factory network). Uses Supabase when DATABASE_URL is set,
 * otherwise a local Postgres (PGlite) in data/pglite. On Vercel, server/vercel.ts is used instead.
 */
const PORT = Number(process.env.PORT ?? 3000);
const ROOT = join(import.meta.dirname, '..');

const db = await createDb();
const applied = await runMigrations(db);
if (applied.length > 0) console.log(`Migrações aplicadas: ${applied.join(', ')}`);
if (await seedIfEmpty(db)) console.log('Banco vazio: dados de exemplo criados.');

const app = createApp(db, { staticDir: join(ROOT, 'dist') });

app.listen(PORT, '0.0.0.0', () => {
  const lanAddresses = Object.values(networkInterfaces())
    .flat()
    .filter((net) => net && net.family === 'IPv4' && !net.internal)
    .map((net) => `http://${net?.address}:${PORT}`);
  console.log(`MRP Bancadas rodando em http://localhost:${PORT} (${process.env.DATABASE_URL ? 'Supabase' : 'banco local PGlite'})`);
  if (lanAddresses.length > 0) console.log(`No celular (mesma rede Wi-Fi): ${lanAddresses.join('  ou  ')}`);
});
