// The real server (createHandler) on PGlite, reached through a fetch adapter, so web
// tests drive the UI against real routes, checks and SQL in one process.
import { createHandler } from "../../src/server/http";
import { createApi } from "../../src/web/api";
import type { LlmClient } from "../../src/core/ai";
import { testDb } from "./db";

export const ORIGIN = "http://localhost:3000";

export async function live(llm: LlmClient | null, env: Record<string, string> = {}) {
  const db = await testDb();
  const clock = { now: Date.UTC(2026, 10, 20, 12) };
  const handler = createHandler({
    db,
    env: { RATE_SECRET: "s", CRON_SECRET: "c", ...env },
    fetch: (async () => ({ status: 200, json: async () => [{ lat: "38.7", lon: "-9.1" }] })) as never,
    now: () => clock.now,
    sleep: async () => {},
    llm,
  });
  const requests: { path: string; headers: Record<string, string> }[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    const headers = { ...(init.headers as Record<string, string>), "x-real-ip": "1.2.3.4", origin: ORIGIN };
    requests.push({ path: url, headers });
    return handler(new Request(`${ORIGIN}${url}`, { ...init, headers }));
  };
  return { db, clock, api: createApi(fetchFn), requests };
}
