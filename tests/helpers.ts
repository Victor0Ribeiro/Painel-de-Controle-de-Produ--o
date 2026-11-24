import { openDb, type Db } from '../server/db.ts';
import { one } from '../server/domain/common.ts';
import { finishOperation, pickAll, startOperation } from '../server/domain/execution.ts';
import { getOrder } from '../server/domain/orders.ts';
import { seedIfEmpty } from '../server/seed.ts';

/** Fresh in-memory database with the example master data and two sample orders. */
export function seededDb(): Db {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  return db;
}

export function emptyDb(): Db {
  return openDb(':memory:');
}

const lookup = (db: Db, sql: string, key: string | number): number => {
  const row = one<{ id: number }>(db, sql, key);
  if (!row) throw new Error(`fixture not found: ${key}`);
  return row.id;
};

export const itemId = (db: Db, code: string): number => lookup(db, 'SELECT id FROM items WHERE code = ?', code);
export const operatorId = (db: Db, name: string): number => lookup(db, 'SELECT id FROM operators WHERE name = ?', name);
export const processId = (db: Db, code: string): number => lookup(db, 'SELECT id FROM processes WHERE code = ?', code);
export const workstationId = (db: Db, name: string): number => lookup(db, 'SELECT id FROM workstations WHERE name = ?', name);
export const stockOf = (db: Db, code: string): number =>
  one<{ stock: number }>(db, 'SELECT stock FROM items WHERE code = ?', code)?.stock ?? Number.NaN;

/**
 * Walks an order through its production steps the way the shop floor must:
 * pick the step's material, start it, report the full quantity. Stops before `stopAt` (process code).
 */
export function runOrder(db: Db, orderId: number, stopAt?: string): void {
  for (const op of getOrder(db, orderId).operations) {
    if (op.process_code === 'SEPARACAO') continue;
    if (op.process_code === stopAt) return;
    pickAll(db, orderId, null, op.id);
    if (op.status === 'PENDENTE') startOperation(db, op.id);
    finishOperation(db, op.id, { storageLocation: 'A-01-01' });
  }
}
