import postgres from 'postgres';
import { toPositional, type Db, type SqlParam } from './db.ts';

const INT8 = 20;
const NUMERIC = 1700;

/**
 * Postgres adapter (Supabase). Use the pooler connection string in transaction mode
 * (port 6543) — prepared statements are disabled because the pooler does not keep them.
 */
export function createPostgresDb(url: string): Db {
  const sql = postgres(url, {
    prepare: false,
    max: Number(process.env.DB_POOL_MAX ?? 3),
    idle_timeout: 20,
    connect_timeout: 15,
    onnotice: () => undefined,
    // COUNT/SUM come back as int8 and ROUND as numeric: the app works with plain numbers.
    types: {
      int8: { to: INT8, from: [INT8], serialize: (value: number) => String(value), parse: (value: string) => Number(value) },
      numeric: { to: NUMERIC, from: [NUMERIC], serialize: (value: number) => String(value), parse: (value: string) => Number(value) },
    },
  });

  const wrap = (client: postgres.Sql | postgres.TransactionSql, inTransaction: boolean): Db => {
    const self: Db = {
      inTransaction,
      async query<T>(text: string, params: readonly SqlParam[] = []): Promise<T[]> {
        const rows = await client.unsafe(toPositional(text), params as postgres.ParameterOrJSON<never>[]);
        return rows as unknown as T[];
      },
      async exec(text: string): Promise<void> {
        await client.unsafe(text).simple();
      },
      async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
        if (inTransaction) return fn(self);
        return sql.begin((t) => fn(wrap(t, true))) as Promise<T>;
      },
      async close(): Promise<void> {
        await sql.end({ timeout: 5 });
      },
    };
    return self;
  };

  return wrap(sql, false);
}
