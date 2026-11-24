import type { Db } from '../db.ts';

/** Error carrying an HTTP status; the API layer turns it into a JSON response. */
export class AppError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const notFound = (what: string): AppError => new AppError(404, `${what} não encontrado(a).`);
export const badRequest = (message: string): AppError => new AppError(400, message);
export const conflict = (message: string): AppError => new AppError(409, message);

const pad = (n: number): string => String(n).padStart(2, '0');

/** Local timestamp "YYYY-MM-DD HH:MM:SS" — sortable and easy to filter by date prefix. */
export function nowStamp(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function todayStamp(date: Date = new Date()): string {
  return nowStamp(date).slice(0, 10);
}

/** Runs fn inside a transaction; rolls back on any error. Nested calls join the outer transaction. */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export type SqlParam = string | number | null;

export function all<T>(db: Db, sql: string, ...params: SqlParam[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function one<T>(db: Db, sql: string, ...params: SqlParam[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

export function run(db: Db, sql: string, ...params: SqlParam[]): number {
  return Number(db.prepare(sql).run(...params).lastInsertRowid);
}

export function logEvent(
  db: Db,
  event: { orderId: number; operationId?: number | null; operatorId?: number | null; type: string; message: string },
): void {
  run(
    db,
    'INSERT INTO order_events (order_id, operation_id, operator_id, type, message, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    event.orderId, event.operationId ?? null, event.operatorId ?? null, event.type, event.message, nowStamp(),
  );
}
