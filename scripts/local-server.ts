// Local API server for development: the real handler on PGlite (in-process Postgres),
// so the app runs with no cloud database. `npm run dev:api` and `npm run dev` (Vite
// proxies /api here). Data lives in .local-db/ unless LOCAL_DB=memory.
import { createServer } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { createHandler } from "../src/server/http";
import { migrate, type SqlExecutor } from "../src/server/store";

const pg = new PGlite(process.env.LOCAL_DB === "memory" ? undefined : ".local-db");
const wrap = (q: Pick<PGlite, "query">, tx: SqlExecutor["transaction"]): SqlExecutor => ({
  async query<T>(sql: string, params: unknown[] = []) {
    return (await q.query(sql, params)).rows as T[];
  },
  transaction: tx,
});
const db: SqlExecutor = wrap(pg, (fn) => pg.transaction(async (t) => { const inner: SqlExecutor = wrap(t, (f) => f(inner)); return fn(inner); }));
await migrate(db);

const handler = createHandler({
  db,
  env: { RATE_SECRET: "local-dev-secret", CRON_SECRET: "local-cron", CLIENT_IP_HEADER: "x-real-ip", ...process.env },
  fetch: globalThis.fetch as never,
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

const port = Number(process.env.PORT ?? 3000);
createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  headers.set("x-real-ip", req.socket.remoteAddress ?? "127.0.0.1");
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const r = await handler(new Request(`http://${req.headers.host}${req.url}`, { method: req.method!, headers, ...(body ? { body } : {}) }));
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`API on http://localhost:${port} (demo AI ${process.env.ANTHROPIC_API_KEY ? "on" : "off"})`));
