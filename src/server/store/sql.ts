// SqlExecutor seam: Neon/Postgres in production (pg Pool), PGlite in tests.
// Only this folder imports a database driver (boundary rule 4).
import pg from "pg";

export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run fn in one transaction. A throw rolls it back. */
  transaction<T>(fn: (q: SqlExecutor) => Promise<T>): Promise<T>;
}

interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}
export interface PoolLike extends Queryable {
  connect(): Promise<Queryable & { release(): void }>;
}

function wrap(q: Queryable, tx: SqlExecutor["transaction"]): SqlExecutor {
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await q.query(sql, params)).rows as T[];
    },
    transaction: tx,
  };
}

/** Postgres through a pool. Each transaction holds one client from BEGIN to COMMIT. */
export function poolExecutor(pool: PoolLike): SqlExecutor {
  const self: SqlExecutor = wrap(pool, async (fn) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const inner = wrap(client, (f) => f(inner)); // nested call joins the open transaction
      const out = await fn(inner);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  });
  return self;
}

/** Production executor. The pool connects lazily, so creating it does no I/O. */
export function postgresExecutor(databaseUrl: string): SqlExecutor {
  return poolExecutor(new pg.Pool({ connectionString: databaseUrl, max: 3, ssl: databaseUrl.includes("localhost") ? false : { rejectUnauthorized: true } }));
}
