import { createApp } from './app.ts';
import { createPostgresDb } from './db-postgres.ts';

/*
 * Entry point of the Vercel serverless function (bundled by scripts/build-vercel.mjs).
 * The database schema is created beforehand with `npm run db:migrate`, never at request time.
 */
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL não configurada na Vercel.');

const app = createApp(createPostgresDb(url));

export default app;
