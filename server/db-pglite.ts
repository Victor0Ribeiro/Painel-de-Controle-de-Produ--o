import { PGlite, type Transaction } from '@electric-sql/pglite';
import { toPositional, type Db, type SqlParam } from './db.ts';

const INT8 = 20;
const NUMERIC = 1700;

/** COUNT/SUM come back as int8 and ROUND as numeric: the app works with plain numbers. */
export const PGLITE_PARSERS = { [INT8]: Number, [NUMERIC]: Number };

/** Wraps a PGlite instance in the app's Db interface. */
export function wrapPglite(pg: PGlite): Db {
  const wrap = (client: PGlite | Transaction, inTransaction: boolean): Db => {
    const self: Db = {
      inTransaction,
      async query<T>(text: string, params: readonly SqlParam[] = []): Promise<T[]> {
        const result = await client.query<T>(toPositional(text), [...params]);
        return result.rows;
      },
      async exec(text: string): Promise<void> {
        await client.exec(text);
      },
      async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
        if (inTransaction) return fn(self);
        return pg.transaction((t) => fn(wrap(t, true)));
      },
      async close(): Promise<void> {
        await pg.close();
      },
    };
    return self;
  };
  return wrap(pg, false);
}

/**
 * PGlite adapter: a real Postgres compiled to WebAssembly, running inside Node.
 * Used for local development (persisted in a folder) and tests (in memory).
 */
export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const pg = new PGlite(dataDir, { parsers: PGLITE_PARSERS });
  await pg.waitReady;
  return wrapPglite(pg);
}
