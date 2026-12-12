// Dev tool: counts SQL round trips per API request on a seeded in-memory database.
// Usage: node scripts/query-count.ts   (no DATABASE_URL needed; never touches production)
import request from 'supertest';
import { createApp } from '../server/app.ts';
import type { Db } from '../server/db.ts';
import { seededDb, masterAgent, TEST_SECRET } from '../tests/helpers.ts';

function counting(db: Db, counter: { n: number }): Db {
  const wrap = (inner: Db): Db => ({
    get inTransaction() { return inner.inTransaction; },
    query: (sql, params) => { counter.n++; return inner.query(sql, params); },
    exec: (sql) => { counter.n++; return inner.exec(sql); },
    tx: (fn) => { counter.n += inner.inTransaction ? 0 : 2; return inner.tx((t) => fn(wrap(t))); },
    close: () => inner.close(),
  });
  return wrap(db);
}

const counter = { n: 0 };
const db = counting(await seededDb(), counter);
const app = createApp(db, { sessionSecret: TEST_SECRET });
const agent = await masterAgent(db, app);
const orderId = (await agent.get('/api/orders')).body?.[0]?.id ?? (await agent.get('/api/orders')).body?.orders?.[0]?.id;
const itemId = (await agent.get('/api/items')).body?.[0]?.id;
const paths = process.argv.slice(2).length ? process.argv.slice(2) : [
  '/api/auth/me', '/api/processes', '/api/workstations', '/api/operators', '/api/orders', `/api/orders/${orderId}`,
  '/api/stock', '/api/items', `/api/items/${itemId}`, `/api/items/${itemId}/explosion`, '/api/queues', '/api/reports/dashboard', '/api/reports/board',
  '/api/reports/history', '/api/reports/events', '/api/people', '/api/sectors', '/api/evaluations', '/api/sales-orders',
  '/api/customers', '/api/replacements', '/api/quality', '/api/suppliers', '/api/purchasing/suggestions',
  '/api/purchasing/items', '/api/purchase-orders', '/api/shipping/ready', '/api/shipping/shipments', '/api/paints',
];
for (const p of paths) {
  counter.n = 0;
  const res = await agent.get(p);
  console.log(`${String(counter.n).padStart(4)} queries  ${res.status}  ${p}`);
}
process.exit(0);
