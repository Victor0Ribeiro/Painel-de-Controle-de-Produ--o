import { join } from 'node:path';

export type SqlParam = string | number | null;

/**
 * Database access used by the whole server. Two implementations:
 * - Postgres (Supabase) in production — `db-postgres.ts`
 * - PGlite (Postgres in WebAssembly) for local use and tests — `db-pglite.ts`
 * SQL is written with `?` placeholders; adapters convert them to `$1, $2…`.
 */
export interface Db {
  readonly inTransaction: boolean;
  query<T>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
  /** Runs one or more statements without parameters (migrations). */
  exec(sql: string): Promise<void>;
  /** Runs fn inside a transaction; nested calls join the outer one. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export const PROCESS_CODES = [
  'SEPARACAO', 'CORTE', 'DOBRA', 'SOLDA', 'LIXA', 'ACABAMENTO', 'USINAGEM', 'ROSCA',
  'INSPECAO', 'PINTURA', 'MONTAGEM', 'EMBALAGEM', 'ENDERECAMENTO',
] as const;

/** Converts `?` placeholders to `$1…$n`, ignoring `?` inside quoted strings. */
export function toPositional(sql: string): string {
  let index = 0;
  let quote: string | null = null;
  let out = '';
  for (const ch of sql) {
    if (quote) {
      if (ch === quote) quote = null;
      out += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === '?') {
      out += `$${++index}`;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Postgres when DATABASE_URL is set (Supabase); otherwise a local PGlite database in data/pglite. */
export async function createDb(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { createPostgresDb } = await import('./db-postgres.ts');
    return createPostgresDb(url);
  }
  const { createPgliteDb } = await import('./db-pglite.ts');
  return createPgliteDb(process.env.PGLITE_DIR ?? join(import.meta.dirname, '..', 'data', 'pglite'));
}
