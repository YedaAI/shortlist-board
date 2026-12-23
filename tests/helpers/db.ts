// PGlite (in-process Postgres) behind the SqlExecutor seam: a real local stand-in,
// so store and guard tests run real SQL without a server (ARCHITECTURE.md, Storage).
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { migrate, type SqlExecutor } from "../../src/server/store";

type Q = Pick<PGlite, "query"> | Transaction;

/** Under jsdom, Node Buffers come from another realm; PGlite checks instanceof Uint8Array. */
const local = (p: unknown) => (ArrayBuffer.isView(p) && !(p instanceof Uint8Array) ? Uint8Array.from(p as Uint8Array) : p);

function wrap(q: Q, tx: SqlExecutor["transaction"]): SqlExecutor {
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await q.query(sql, params.map(local))).rows as T[];
    },
    transaction: tx,
  };
}

export async function testDb(): Promise<SqlExecutor & { reset(): Promise<void>; pg: PGlite }> {
  const pg = await PGlite.create();
  const exec = wrap(pg, (fn) =>
    pg.transaction(async (t) => {
      const inner: SqlExecutor = wrap(t, (f) => f(inner));
      return fn(inner);
    }),
  );
  await migrate(exec);
  return {
    ...exec,
    pg,
    async reset() {
      await pg.exec("truncate boards, options, votes, spend_bucket, spend_call, rate_window, geocode_gate, board_stats, settings cascade");
    },
  };
}
