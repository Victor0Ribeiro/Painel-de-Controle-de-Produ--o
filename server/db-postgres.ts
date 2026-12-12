import postgres from 'postgres';
import { toPositional, type Db, type SqlParam } from './db.ts';

const INT8 = 20;
const NUMERIC = 1700;
const DEFAULT_MAX_CONNECTIONS = 5;

/** Lets at most `permits` callers run at once; the rest wait in arrival order. */
export class Limiter {
  private free: number;
  private readonly waiting: Array<() => void> = [];

  constructor(permits: number) {
    this.free = Math.max(1, permits);
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free -= 1;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free += 1;
    }
  }
}

/**
 * Postgres adapter (Supabase). Use the pooler connection string in transaction mode
 * (port 6543) — prepared statements are disabled because the pooler does not keep them.
 *
 * The Supabase pooler loses queries that postgres.js pipelines on a busy connection (they hang
 * forever). So the adapter never has more queries in flight than connections, and queries inside
 * a transaction (one connection) run one at a time. Independent reads can still use Promise.all.
 */
export function createPostgresDb(url: string, options: { maxConnections?: number } = {}): Db {
  const max = options.maxConnections ?? Number(process.env.DB_POOL_MAX ?? DEFAULT_MAX_CONNECTIONS);
  const sql = postgres(url, {
    prepare: false,
    max,
    // Keep connections between requests: opening one costs several round trips (TCP + TLS + auth).
    idle_timeout: 300,
    connect_timeout: 15,
    onnotice: () => undefined,
    // COUNT/SUM come back as int8 and ROUND as numeric: the app works with plain numbers.
    types: {
      int8: { to: INT8, from: [INT8], serialize: (value: number) => String(value), parse: (value: string) => Number(value) },
      numeric: { to: NUMERIC, from: [NUMERIC], serialize: (value: number) => String(value), parse: (value: string) => Number(value) },
    },
  });
  const pool = new Limiter(max);

  const wrap = (client: postgres.Sql | postgres.TransactionSql, inTransaction: boolean, limiter: Limiter): Db => {
    const self: Db = {
      inTransaction,
      query<T>(text: string, params: readonly SqlParam[] = []): Promise<T[]> {
        return limiter.run(async () => {
          const rows = await client.unsafe(toPositional(text), params as postgres.ParameterOrJSON<never>[]);
          return rows as unknown as T[];
        });
      },
      exec(text: string): Promise<void> {
        return limiter.run(async () => {
          await client.unsafe(text).simple();
        });
      },
      async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
        if (inTransaction) return fn(self);
        // The transaction holds one connection (one pool slot) until it ends.
        return pool.run(() => sql.begin((t) => fn(wrap(t, true, new Limiter(1)))) as Promise<T>);
      },
      async close(): Promise<void> {
        await sql.end({ timeout: 5 });
      },
    };
    return self;
  };

  return wrap(sql, false, pool);
}
