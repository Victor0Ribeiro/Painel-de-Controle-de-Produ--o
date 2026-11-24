import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { seedIfEmpty } from './seed.ts';

const PORT = Number(process.env.PORT ?? 3000);
const ROOT = join(import.meta.dirname, '..');
const DB_PATH = process.env.DB_PATH ?? join(ROOT, 'data', 'mrp.db');

const db = openDb(DB_PATH);
seedIfEmpty(db);

const app = createApp(db, join(ROOT, 'dist'));

app.listen(PORT, '0.0.0.0', () => {
  const lanAddresses = Object.values(networkInterfaces())
    .flat()
    .filter((net) => net && net.family === 'IPv4' && !net.internal)
    .map((net) => `http://${net?.address}:${PORT}`);
  console.log(`MRP Bancadas rodando em http://localhost:${PORT}`);
  if (lanAddresses.length > 0) console.log(`No celular (mesma rede Wi-Fi): ${lanAddresses.join('  ou  ')}`);
});
