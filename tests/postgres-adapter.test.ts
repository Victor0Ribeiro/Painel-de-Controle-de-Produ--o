import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresDb } from '../server/db-postgres.ts';
import type { Db } from '../server/db.ts';
import { finishOperation, pickAll, startOperation } from '../server/domain/execution.ts';
import { createOrder } from '../server/domain/orders.ts';
import { dashboard, operationHistory } from '../server/domain/reports.ts';
import { listStock } from '../server/domain/stock.ts';
import { runMigrations } from '../server/migrate.ts';
import { seedIfEmpty } from '../server/seed.ts';

/*
 * The production adapter (postgres.js, used with Supabase) talking to a real Postgres server
 * over the network protocol — PGlite exposed through a local socket.
 */
const PORT = 5499;
let pg: PGlite;
let server: PGLiteSocketServer;
let db: Db;

beforeAll(async () => {
  pg = await PGlite.create();
  server = new PGLiteSocketServer({ db: pg, port: PORT, host: '127.0.0.1' });
  await server.start();
  // The PGlite socket server takes one connection at a time.
  db = createPostgresDb(`postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`, { maxConnections: 1 });
  await runMigrations(db);
  await seedIfEmpty(db);
});

afterAll(async () => {
  await db?.close();
  await server?.stop();
  await pg?.close();
});

describe('adaptador Postgres (Supabase)', () => {
  it('migra, popula e devolve contagens e somas como número', async () => {
    const chapa = (await listStock(db)).find((r) => r.code === '000912');
    expect(chapa).toMatchObject({ stock: 4900, reserved: 148, picked: 100 });
    const dash = await dashboard(db);
    expect(typeof dash.finished_today).toBe('number');
    expect(dash.orders_by_status.EM_PRODUCAO).toBe(1);
  });

  it('aponta uma etapa de ponta a ponta com parâmetros e transações', async () => {
    const [item] = await db.query<{ id: number }>('SELECT id FROM mrp.items WHERE code = ?', ['000395']);
    const order = await createOrder(db, { itemId: item?.id ?? 0, quantity: 2, generateChildren: false });
    const cut = order.operations.find((o) => o.process_code === 'CORTE');
    await pickAll(db, order.id, null, cut?.id ?? 0);
    await startOperation(db, cut?.id ?? 0);
    const done = await finishOperation(db, cut?.id ?? 0, { qtyDone: 2 });
    expect(done.operations.find((o) => o.id === cut?.id)).toMatchObject({ status: 'CONCLUIDA', qty_done: 2 });
    const [history] = await operationHistory(db, {});
    expect(typeof history?.minutes).toBe('number');
  });

  it('desfaz a transação inteira quando algo falha', async () => {
    const [before] = await db.query<{ stock: number }>("SELECT stock FROM mrp.items WHERE code = '001775'");
    await expect(db.tx(async (t) => {
      await t.query("UPDATE mrp.items SET stock = 0 WHERE code = '001775'");
      throw new Error('falha no meio');
    })).rejects.toThrow('falha no meio');
    const [after] = await db.query<{ stock: number }>("SELECT stock FROM mrp.items WHERE code = '001775'");
    expect(after?.stock).toBe(before?.stock);
  });
});
