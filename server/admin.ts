import { createDb } from './db.ts';
import { upsertMaster } from './domain/people.ts';
import { runMigrations } from './migrate.ts';
import { MIN_PASSWORD_LENGTH } from './secrets.ts';

/**
 * Creates the owner's master account (full access), or resets its password, from environment
 * variables, so the password never goes into the code or the repository:
 *   ADMIN_EMAIL=... ADMIN_PASSWORD=... [ADMIN_NAME=...] npm run admin:create
 */
const email = process.env.ADMIN_EMAIL?.trim();
const password = process.env.ADMIN_PASSWORD;
const name = process.env.ADMIN_NAME?.trim() || 'Administrador';

if (!email || !password) {
  console.error('Defina ADMIN_EMAIL e ADMIN_PASSWORD para criar o usuário mestre.');
  process.exit(1);
}
if (password.length < MIN_PASSWORD_LENGTH) {
  console.error(`A senha do usuário mestre precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`);
  process.exit(1);
}

const db = await createDb();
try {
  await runMigrations(db);
  await upsertMaster(db, { email, password, name });
  console.log(`Usuário mestre ${email.toLowerCase()} pronto (acesso total).`);
} finally {
  await db.close();
}
