import type { Db, SqlParam } from '../db.ts';
import { actorLabel, currentActor } from '../context.ts';

export type { SqlParam };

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

/**
 * Factory time zone. Servers (Vercel) run in UTC, so timestamps are always produced in this
 * zone explicitly; Brazil has no daylight saving time since 2019.
 */
const APP_TZ = process.env.APP_TZ ?? 'America/Sao_Paulo';
const stampFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/** Local factory timestamp "YYYY-MM-DD HH:MM:SS" — sortable and easy to filter by date prefix. */
export function nowStamp(date: Date = new Date()): string {
  const parts = Object.fromEntries(stampFormat.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function todayStamp(date: Date = new Date()): string {
  return nowStamp(date).slice(0, 10);
}

/** Runs fn inside a transaction; nested calls join the outer transaction. */
export function tx<T>(db: Db, fn: (db: Db) => Promise<T>): Promise<T> {
  return db.tx(fn);
}

export function all<T>(db: Db, sql: string, ...params: SqlParam[]): Promise<T[]> {
  return db.query<T>(sql, params);
}

export async function one<T>(db: Db, sql: string, ...params: SqlParam[]): Promise<T | undefined> {
  return (await db.query<T>(sql, params))[0];
}

export async function run(db: Db, sql: string, ...params: SqlParam[]): Promise<void> {
  await db.query(sql, params);
}

/** INSERT that returns the new row id. */
export async function insert(db: Db, sql: string, ...params: SqlParam[]): Promise<number> {
  const [row] = await db.query<{ id: number }>(`${sql} RETURNING id`, params);
  if (!row) throw new Error('INSERT sem id retornado');
  return row.id;
}

/** Records an order event, including the collaborator who was logged in. */
export async function logEvent(
  db: Db,
  event: { orderId: number; operationId?: number | null; operatorId?: number | null; type: string; message: string },
): Promise<void> {
  const actor = currentActor();
  await run(
    db,
    `INSERT INTO mrp.order_events (order_id, operation_id, operator_id, type, message, created_at, actor, person_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    event.orderId, event.operationId ?? null, event.operatorId ?? null, event.type, event.message, nowStamp(),
    actor ? actorLabel(actor) : null, actor?.id ?? null,
  );
}

/** Locks the order row until the transaction ends, so concurrent reports cannot interleave. */
export async function lockOrder(db: Db, orderId: number): Promise<void> {
  await run(db, 'SELECT id FROM mrp.production_orders WHERE id = ? FOR UPDATE', orderId);
}
