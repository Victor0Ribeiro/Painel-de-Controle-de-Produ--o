import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import type { Express } from 'express';
import { PGLITE_PARSERS, wrapPglite } from '../server/db-pglite.ts';
import type { Db } from '../server/db.ts';
import { one } from '../server/domain/common.ts';
import { finishOperation, pickAll, startOperation } from '../server/domain/execution.ts';
import { getOrder } from '../server/domain/orders.ts';
import { runMigrations } from '../server/migrate.ts';
import { upsertMaster } from '../server/domain/people.ts';
import { SEED_PIN, seedIfEmpty } from '../server/seed.ts';

export const TEST_SECRET = 'segredo-de-teste-com-pelo-menos-32-caracteres';

/*
 * Each test gets its own in-memory Postgres (PGlite). Migrating + seeding is done once per test
 * file into a template, and every test starts from a copy of that template.
 */
let seededTemplate: Promise<Blob> | undefined;
let emptyTemplate: Promise<Blob> | undefined;

async function buildTemplate(seed: boolean): Promise<Blob> {
  const pg = new PGlite({ parsers: PGLITE_PARSERS });
  const db = wrapPglite(pg);
  await runMigrations(db);
  if (seed) await seedIfEmpty(db);
  const dump = await pg.dumpDataDir('none');
  await pg.close();
  return dump;
}

async function fromTemplate(template: Promise<Blob>): Promise<Db> {
  const pg = new PGlite({ loadDataDir: await template, parsers: PGLITE_PARSERS });
  await pg.waitReady;
  return wrapPglite(pg);
}

/** Fresh database with the example master data, two sample orders, sectors and example people. */
export function seededDb(): Promise<Db> {
  seededTemplate ??= buildTemplate(true);
  return fromTemplate(seededTemplate);
}

export function emptyDb(): Promise<Db> {
  emptyTemplate ??= buildTemplate(false);
  return fromTemplate(emptyTemplate);
}

async function lookup(db: Db, sql: string, key: string | number): Promise<number> {
  const row = await one<{ id: number }>(db, sql, key);
  if (!row) throw new Error(`fixture not found: ${key}`);
  return row.id;
}

export const itemId = (db: Db, code: string) => lookup(db, 'SELECT id FROM mrp.items WHERE code = ?', code);
export const operatorId = (db: Db, name: string) => lookup(db, 'SELECT id FROM mrp.operators WHERE name = ?', name);
export const processId = (db: Db, code: string) => lookup(db, 'SELECT id FROM mrp.processes WHERE code = ?', code);
export const workstationId = (db: Db, name: string) => lookup(db, 'SELECT id FROM mrp.workstations WHERE name = ?', name);
export const stockOf = async (db: Db, code: string): Promise<number> =>
  (await one<{ stock: number }>(db, 'SELECT stock FROM mrp.items WHERE code = ?', code))?.stock ?? Number.NaN;

/**
 * Walks an order through its production steps the way the shop floor must:
 * pick the step's material, start it, report the full quantity. Stops before `stopAt` (process code).
 */
export async function runOrder(db: Db, orderId: number, stopAt?: string): Promise<void> {
  for (const op of (await getOrder(db, orderId)).operations) {
    if (op.process_code === 'SEPARACAO') continue;
    if (op.process_code === stopAt) return;
    await pickAll(db, orderId, null, op.id);
    if (op.status === 'PENDENTE') await startOperation(db, op.id);
    await finishOperation(db, op.id, { storageLocation: 'A-01-01' });
  }
}

/** Seeded people: Paula (9001) is PPCP, Matheus (1002) is Produção, Luan (1001) is Logística, Rita (9002) is RH. */
export const PPCP_BADGE = '9001';

/** Supertest agent logged in by badge + PIN (default: Paula, PPCP, who can do every shop-floor task). */
export async function badgeAgent(app: Express, registration = PPCP_BADGE, pin = SEED_PIN): Promise<ReturnType<typeof request.agent>> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/badge').send({ registration, pin });
  if (res.status !== 200) throw new Error(`login de crachá falhou: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

export const MASTER = { email: 'Dono@Teste.dev', password: 'senha-forte-123', name: 'Dono' };

/** Supertest agent logged in as the owner (master, full access) by e-mail + password. */
export async function masterAgent(db: Db, app: Express): Promise<ReturnType<typeof request.agent>> {
  await upsertMaster(db, MASTER);
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/office').send({ email: MASTER.email.toLowerCase(), password: MASTER.password });
  if (res.status !== 200) throw new Error(`login do mestre falhou: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}
