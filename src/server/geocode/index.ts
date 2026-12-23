// Nominatim adapter with one global 1 request/second gate (a row in geocode_gate).
// The model never supplies coordinates. The User-Agent names the app and repo only.
import type { Point } from "../../core/board/index.js";
import type { SqlExecutor } from "../store/index.js";

export type GeocodeResult =
  | { status: "resolved"; point: Point }
  | { status: "not_found" }
  | { status: "rate_limited" }
  | { status: "error" };

export interface GeocodeDeps {
  db: SqlExecutor;
  fetch: (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  url: string;
  userAgent: string;
  /** Longest wait for a gate slot before the call gives up as rate_limited. */
  maxWaitMs?: number;
}

/** Take the next 1-second slot. Null when the slot is further away than maxWait. */
export async function takeSlot(db: SqlExecutor, now: number, maxWaitMs: number): Promise<number | null> {
  return db.transaction(async (q) => {
    await q.query("insert into geocode_gate (id, next_slot) values (1, $1::timestamptz) on conflict (id) do nothing", [new Date(now).toISOString()]);
    const [r] = await q.query<{ next_slot: unknown }>("select next_slot from geocode_gate where id = 1 for update");
    const slot = Math.max(now, new Date(r!.next_slot as string).getTime());
    if (slot - now > maxWaitMs) return null;
    await q.query("update geocode_gate set next_slot = $1::timestamptz where id = 1", [new Date(slot + 1000).toISOString()]);
    return slot;
  });
}

export async function geocode(d: GeocodeDeps, address: string): Promise<GeocodeResult> {
  const now = d.now();
  const slot = await takeSlot(d.db, now, d.maxWaitMs ?? 5000);
  if (slot === null) return { status: "rate_limited" };
  if (slot > now) await d.sleep(slot - now);
  let res: { status: number; json(): Promise<unknown> };
  try {
    res = await d.fetch(`${d.url}/search?format=jsonv2&limit=1&q=${encodeURIComponent(address)}`, {
      headers: { "user-agent": d.userAgent, accept: "application/json" },
    });
  } catch {
    return { status: "error" };
  }
  if (res.status === 429) return { status: "rate_limited" };
  if (res.status !== 200) return { status: "error" };
  const body = (await res.json()) as { lat?: string; lon?: string }[];
  const hit = Array.isArray(body) ? body[0] : undefined;
  const lat = Number(hit?.lat);
  const lng = Number(hit?.lon);
  if (!hit || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { status: "not_found" };
  return { status: "resolved", point: { lat, lng, by: "geocoder" } };
}
