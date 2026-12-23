// Guard: client identity, rate windows and the demo spend ledger (ADR-0007).
// The ledger follows docs/state-models/demo-spend-reservation.md: reserve the worst
// case on three buckets in one transaction (M6) → call → settle the actual cost.
// A reservation is released only when the provider surely did not bill (H2).
import { randomUUID } from "node:crypto";
import {
  AiStepError, costUsd, LlmHttpError, NOT_BILLED_STATUSES, StepOutputError, worstCaseUsd,
  type LlmClient, type LlmRequest,
} from "../../core/ai/index.js";
import { spendTransition, DAY_MS, type SpendEvent, type SpendState } from "../../core/state/index.js";
import { hmacHex } from "../access/index.js";
import { log } from "../log/index.js";
import type { SqlExecutor } from "../store/index.js";

// ---------------- Client identity (M2) ----------------

/** IPv4 as is; IPv6 cut to its /64 prefix so one host cannot rotate addresses. */
export function ipPrefix(ip: string): string {
  const s = ip.trim();
  if (!s.includes(":")) return s;
  const [head, tail = ""] = s.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const full = s.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return `${full.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * HMAC(secret, ip prefix + UTC date): no raw IP is stored. Null when the trusted
 * header is missing — the caller fails closed.
 */
export function clientKey(req: Request, header: string, secret: string, now: number): string | null {
  const raw = req.headers.get(header);
  if (!raw) return null;
  const ip = raw.split(",")[0]!.trim();
  if (!ip) return null;
  return hmacHex(secret, `${ipPrefix(ip)}|${new Date(now).toISOString().slice(0, 10)}`).slice(0, 32);
}

// ---------------- Rate windows ----------------

export interface RateRule {
  limit: number;
  windowMs: number;
}

export const RULES = {
  extractHour: { limit: 5, windowMs: 3_600_000 },
  extractDay: { limit: 20, windowMs: DAY_MS },
  createHour: { limit: 10, windowMs: 3_600_000 },
  filtersBoardHour: { limit: 30, windowMs: 3_600_000 },
  votesHour: { limit: 120, windowMs: 3_600_000 },
  failedLookups: { limit: 30, windowMs: 600_000 },
  geocodeHour: { limit: 60, windowMs: 3_600_000 },
  ticketOptions: { limit: 30, windowMs: 3_600_000 },
  globalHour: { limit: 600, windowMs: 3_600_000 },
} as const satisfies Record<string, RateRule>;

/** Count one hit in the current fixed window. False when the hit is over the limit. */
export async function rateLimit(db: SqlExecutor, key: string, rule: RateRule, now: number): Promise<boolean> {
  const start = new Date(Math.floor(now / rule.windowMs) * rule.windowMs).toISOString();
  const [r] = await db.query<{ count: number }>(
    `insert into rate_window (key, window_start, count) values ($1, $2::timestamptz, 1)
     on conflict (key, window_start) do update set count = rate_window.count + 1 returning count`,
    [key, start],
  );
  return r!.count <= rule.limit;
}

// ---------------- Spend ledger ----------------

export interface Caps {
  monthUsd: number;
  dayUsd: number;
  ipDayUsd: number;
}

export interface Reservation {
  id: string;
  usd: number;
  buckets: string[];
}

/** Days an IP-day key is kept in the ledger (it is needed only on its own day). */
export const LEDGER_KEY_DAYS = 2;
/** Days a closed, content-free call row is kept (about 13 months, for billing checks). */
export const LEDGER_KEEP_DAYS = 400;

export class SpendLedger {
  constructor(private readonly db: SqlExecutor, private readonly caps: Caps) {}

  buckets(now: number, ipKey: string): { bucket: string; cap: number }[] {
    const d = new Date(now).toISOString();
    return [
      { bucket: `m:${d.slice(0, 7)}`, cap: this.caps.monthUsd },
      { bucket: `d:${d.slice(0, 10)}`, cap: this.caps.dayUsd },
      { bucket: `ip:${ipKey}:${d.slice(0, 10)}`, cap: this.caps.ipDayUsd },
    ];
  }

  /** T2/T3: all three buckets take the reservation, or none does. */
  async reserve(kind: string, model: string, usd: number, ipKey: string, now: number): Promise<Reservation | null> {
    const bs = this.buckets(now, ipKey);
    const id = randomUUID();
    try {
      await this.db.transaction(async (q) => {
        for (const b of bs) {
          await q.query("insert into spend_bucket (bucket, cap_usd) values ($1, $2) on conflict (bucket) do update set cap_usd = $2", [b.bucket, b.cap]);
          const ok = await q.query(
            "update spend_bucket set reserved_usd = reserved_usd + $2 where bucket = $1 and spent_usd + reserved_usd + $2 <= cap_usd returning bucket",
            [b.bucket, usd],
          );
          if (ok.length === 0) throw new DeniedSignal();
        }
        await q.query(
          "insert into spend_call (id, buckets, kind, model, reserved_usd, status, at) values ($1, $2, $3, $4, $5, 'reserved', $6::timestamptz)",
          [id, bs.map((b) => b.bucket), kind, model, usd, new Date(now).toISOString()],
        );
      });
    } catch (e) {
      if (e instanceof DeniedSignal) return null;
      throw e;
    }
    return { id, usd, buckets: bs.map((b) => b.bucket) };
  }

  async markCalling(r: Reservation): Promise<void> {
    await this.db.query("update spend_call set status = 'calling' where id = $1", [r.id]);
  }

  /** Move the reservation to spent (settle) or drop it (release). */
  async close(r: Reservation, how: "settled" | "released", actualUsd: number, tokens?: { input: number; output: number }): Promise<void> {
    await this.db.transaction(async (q) => {
      for (const b of r.buckets) {
        await q.query(
          "update spend_bucket set reserved_usd = greatest(reserved_usd - $2, 0), spent_usd = spent_usd + $3 where bucket = $1",
          [b, r.usd, how === "settled" ? actualUsd : 0],
        );
      }
      await q.query(
        "update spend_call set status = $2, actual_usd = $3, input_tokens = $4, output_tokens = $5 where id = $1",
        [r.id, how, how === "settled" ? actualUsd : 0, tokens?.input ?? null, tokens?.output ?? null],
      );
    });
  }

  /** T6/T13: a reservation left by a crash settles at its worst case. */
  async settleStale(now: number, olderThanMs = 10 * 60_000): Promise<number> {
    const rows = await this.db.query<{ id: string; reserved_usd: number; buckets: string[]; status: SpendState }>(
      "select id, reserved_usd, buckets, status from spend_call where status in ('reserved', 'calling') and at < $1::timestamptz",
      [new Date(now - olderThanMs).toISOString()],
    );
    for (const r of rows) {
      const step = spendTransition(r.status, "CRON_STALE", {});
      await this.close({ id: r.id, usd: r.reserved_usd, buckets: r.buckets }, "settled", r.reserved_usd);
      log("spend_stale_settled", { row: step.row, usd: r.reserved_usd });
    }
    return rows.length;
  }

  /**
   * Retention for the ledger (daily cron, after settleStale). The IP-day key is a
   * pseudonymous per-client value: its bucket and its copy in closed call rows go
   * after LEDGER_KEY_DAYS. Closed call rows (no content) go after LEDGER_KEEP_DAYS.
   * Monthly buckets hold only totals and stay. Open rows are never touched.
   * Returns the number of call rows deleted.
   */
  async purgeOld(now: number): Promise<number> {
    const keyCut = new Date(now - LEDGER_KEY_DAYS * DAY_MS).toISOString();
    await this.db.query("delete from spend_bucket where (bucket like 'd:%' or bucket like 'ip:%') and right(bucket, 10) < $1", [keyCut.slice(0, 10)]);
    await this.db.query(
      `update spend_call set buckets = array(select b from unnest(buckets) with ordinality as t(b, i) where b not like 'ip:%' order by i)
       where status not in ('reserved', 'calling') and at < $1::timestamptz`,
      [keyCut],
    );
    const gone = await this.db.query(
      "delete from spend_call where status not in ('reserved', 'calling') and at < $1::timestamptz returning id",
      [new Date(now - LEDGER_KEEP_DAYS * DAY_MS).toISOString()],
    );
    return gone.length;
  }

  async spent(bucket: string): Promise<{ reserved: number; spent: number } | null> {
    const [r] = await this.db.query<{ reserved_usd: number; spent_usd: number }>("select reserved_usd, spent_usd from spend_bucket where bucket = $1", [bucket]);
    return r ? { reserved: r.reserved_usd, spent: r.spent_usd } : null;
  }
}

class DeniedSignal extends Error {}

export interface DemoContext {
  ledger: SpendLedger;
  ipKey: string;
  kind: "catalog" | "option" | "filters";
  now: () => number;
  /** Kill switch (L6): env DEMO_AI=off, or the settings row demo_ai = off. */
  enabled: () => Promise<boolean>;
}

function track(state: SpendState, event: SpendEvent, ctx: Parameters<typeof spendTransition>[2] = {}): SpendState {
  const s = spendTransition(state, event, ctx);
  if (s.unhandled) log("spend_unhandled_event", { state, event });
  return s.state;
}

/**
 * withDemoBudget as an LlmClient decorator: every demo call runs reserve → call → settle.
 * Throws AiStepError("unavailable") when the demo is off and ("cap_reached") when a cap
 * would be passed; the endpoint turns these into 503 and 402.
 */
export function guardedClient(llm: LlmClient, d: DemoContext): LlmClient {
  return {
    async complete(r: LlmRequest) {
      let state: SpendState = "requested";
      if (!(await d.enabled())) {
        track(state, "DEMO_DISABLED");
        throw new AiStepError("unavailable", "the demo AI is off; use your own key or enter values by hand");
      }
      const est = worstCaseUsd(r.model, r.system.length + r.user.length + JSON.stringify(r.schema).length, r.maxTokens);
      const res = await d.ledger.reserve(d.kind, r.model, est, d.ipKey, d.now());
      if (!res) {
        track(state, "RESERVE_DENIED");
        throw new AiStepError("cap_reached", "Demo limit reached — use your own key or enter values by hand.");
      }
      state = track(state, "RESERVE_OK");
      await d.ledger.markCalling(res);
      state = track(state, "CALL_SENT");
      try {
        const out = await llm.complete(r);
        const actual = costUsd(r.model, out.usage);
        if (spendTransition(state, "RESPONSE_OK", { actual, reserved: est }).row === "T8") log("spend_over_reservation", { usd: actual, reservedUsd: est, kind: d.kind });
        await d.ledger.close(res, "settled", actual, { input: out.usage.inputTokens, output: out.usage.outputTokens });
        log("demo_call", { kind: d.kind, model: r.model, inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, usd: actual });
        return out;
      } catch (e) {
        if (e instanceof StepOutputError) {
          // Billed, but unusable: settle what the provider reported.
          await d.ledger.close(res, "settled", costUsd(r.model, e.usage), { input: e.usage.inputTokens, output: e.usage.outputTokens });
        } else if (e instanceof LlmHttpError && NOT_BILLED_STATUSES.includes(e.status)) {
          track(state, "RESPONSE_ERROR", { status: e.status }); // T9
          await d.ledger.close(res, "released", 0);
        } else {
          track(state, e instanceof LlmHttpError ? "RESPONSE_ERROR" : "TIMEOUT", e instanceof LlmHttpError ? { status: e.status } : {}); // T10/T11
          await d.ledger.close(res, "settled", est);
        }
        log("demo_call_failed", { kind: d.kind, error: e instanceof Error ? e.name : "Error" });
        throw e;
      }
    },
  };
}
