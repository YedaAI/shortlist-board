// HTTP handlers: Web-standard Request → Response, one router, no framework (ADR-0003).
// Each handler is thin: it checks the request, asks access/store/guard, and maps
// errors to a status. One catch logs only the error class and returns a generic 500 (M3).
import { randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AttributeSchema, BoardContentSchema, EditSchema, IdSchema, LIMITS } from "../../core/board/index.js";
import {
  AiStepError, EFFORT, LlmHttpError, MODEL_PIN, runCatalog, runFilters, runOption,
  type FetchFn, type LlmClient, type StepConfig,
} from "../../core/ai/index.js";
import { isTable } from "../../core/table/index.js";
import { bearer, sha256Hex, sign, verify, type Access } from "../access/index.js";
import { demoClient } from "../anthropic/index.js";
import { geocode } from "../geocode/index.js";
import { clientKey, guardedClient, rateLimit, RULES, SpendLedger, type RateRule } from "../guard/index.js";
import { log } from "../log/index.js";
import { BoardStore, migrate, postgresExecutor, StoreError, type SqlExecutor } from "../store/index.js";

export interface Deps {
  db: SqlExecutor;
  env: Record<string, string | undefined>;
  fetch: FetchFn & ((url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>);
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Tests inject a fake; production builds the demo client from the env. */
  llm?: LlmClient | null;
}

export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string = code) {
    super(message);
    this.name = "HttpError";
  }
}

export const MAX_BODY = 512_000;
const VOTER_RE = /^[A-Za-z0-9_-]{22}$/;

const SECURITY_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

export function json(status: number, body: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: SECURITY_HEADERS });
}

/** M2: a write must be JSON and same-origin. */
export function checkWrite(req: Request, appOrigin: string | undefined): void {
  const url = new URL(req.url);
  const origin = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  const allowed = appOrigin ?? url.origin;
  if (!(origin === allowed || (origin === null && site === "same-origin"))) throw new HttpError(403, "bad_origin");
  if (req.method !== "DELETE" && !(req.headers.get("content-type") ?? "").startsWith("application/json")) throw new HttpError(415, "json_only");
}

export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY) throw new HttpError(413, "too_large");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, "too_large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HttpError(400, "bad_json");
  }
  const p = schema.safeParse(raw);
  if (!p.success) throw new HttpError(400, "invalid", p.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return p.data;
}

function storeError(e: StoreError): HttpError {
  const status = { invalid: 400, conflict: 409, not_found: 404, too_large: 413, full: 503 }[e.code];
  return new HttpError(status, e.code, e.message);
}

function aiError(e: unknown): HttpError | null {
  if (e instanceof AiStepError) {
    const status = { cap_reached: 402, unavailable: 503, rate_limited: 429, auth: 502, failed: 502 }[e.code];
    return new HttpError(status, e.code, e.message);
  }
  if (e instanceof LlmHttpError) return new HttpError(e.status === 429 ? 503 : 502, "model_error", "the model call failed; try again or enter values by hand");
  if (e instanceof Error && e.name === "LlmTransportError") return new HttpError(504, "model_timeout", "the model call timed out; try again");
  return null;
}

const CatalogBody = z.object({ text: z.string().min(1).max(LIMITS.pasteChars) });
const CatalogList = z.array(AttributeSchema).min(1).max(LIMITS.attributes);
const OptionBody = z.object({ ticket: z.string().max(2000), text: z.string().max(LIMITS.pasteChars), segment: z.string().min(1).max(LIMITS.pasteChars), catalog: CatalogList });
const FiltersBody = z.object({ request: z.string().min(1).max(LIMITS.request) });
const CreateBody = z.object({ board: BoardContentSchema });
const EditsBody = z.object({ version: z.number().int().min(1), edits: z.array(EditSchema).min(1).max(50) });
const VoteBody = z.object({ optionId: IdSchema, voterId: z.string().regex(VOTER_RE), name: z.string().max(LIMITS.displayName), value: z.union([z.literal(1), z.literal(-1), z.literal(0)]) });
const RotateBody = z.object({ which: z.enum(["share", "owner"]) });
const GeocodeBody = z.object({ address: z.string().min(1).max(LIMITS.text) });

interface Ticket {
  id: string;
  ph: string;
  ch: string;
  exp: number;
}

export function createHandler(d: Deps): (req: Request) => Promise<Response> {
  const store = new BoardStore(d.db);
  const secret = d.env.RATE_SECRET ?? "";
  const ipHeader = d.env.CLIENT_IP_HEADER ?? "x-real-ip";
  const ledger = new SpendLedger(d.db, {
    monthUsd: Number(d.env.DEMO_CAP_USD ?? "20"),
    dayUsd: Number(d.env.DEMO_DAY_CAP_USD ?? "1.5"),
    ipDayUsd: Number(d.env.DEMO_IP_DAY_CAP_USD ?? "0.5"),
  });
  const llm = d.llm === undefined ? demoClient(d.env, d.fetch) : d.llm;
  const today = () => new Date(d.now()).toISOString().slice(0, 10);

  async function demoEnabled(): Promise<boolean> {
    if (!llm || d.env.DEMO_AI === "off") return false;
    const [r] = await d.db.query<{ value: string }>("select value from settings where key = 'demo_ai'");
    return r?.value !== "off";
  }

  function ipOf(req: Request): string {
    const k = clientKey(req, ipHeader, secret, d.now());
    if (!k) throw new HttpError(400, "no_client_ip");
    return k;
  }

  async function limit(key: string, rule: RateRule): Promise<void> {
    if (!(await rateLimit(d.db, key, rule, d.now()))) throw new HttpError(429, "rate_limited", "too many requests; wait and try again");
  }

  async function access(req: Request, ip: string, role?: "owner"): Promise<Access> {
    const token = bearer(req);
    const a = token ? await store.authorize(token, d.now()) : null;
    if (!a) {
      await limit(`lookup:${ip}`, RULES.failedLookups);
      throw new HttpError(404, "not_found", "this board does not exist or has expired");
    }
    if (role === "owner" && a.role !== "owner") throw new HttpError(403, "owner_only");
    return a;
  }

  function steps(ip: string, kind: "catalog" | "option" | "filters"): StepConfig {
    return {
      llm: guardedClient(llm!, { ledger, ipKey: ip, kind, now: d.now, enabled: demoEnabled }),
      model: MODEL_PIN,
      effort: EFFORT,
      today: today(),
    };
  }

  async function route(req: Request, path: string): Promise<Response> {
    const m = req.method;
    if (m === "GET" && path === "/cron/purge") {
      const want = Buffer.from(`Bearer ${d.env.CRON_SECRET ?? ""}`);
      const got = Buffer.from(req.headers.get("authorization") ?? "");
      if (!d.env.CRON_SECRET || got.length !== want.length || !timingSafeEqual(got, want)) throw new HttpError(401, "unauthorized");
      const purged = await store.purgeExpired(d.now());
      const settled = await ledger.settleStale(d.now());
      const ledgerRows = await ledger.purgeOld(d.now()); // after settleStale: no stale open rows remain
      log("cron_purge", { count: purged });
      return json(200, { purged, settled, ledgerRows });
    }
    if (m === "GET" && path === "/config") {
      return json(200, {
        demoAi: await demoEnabled(),
        model: MODEL_PIN,
        tileUrl: d.env.TILE_URL ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        tileAttribution: d.env.TILE_ATTRIBUTION ?? "© OpenStreetMap contributors",
        tileAttributionUrl: d.env.TILE_ATTRIBUTION_URL ?? "https://www.openstreetmap.org/copyright",
      });
    }
    if (m !== "GET") checkWrite(req, d.env.APP_ORIGIN);
    const ip = ipOf(req);
    await limit(`global:${new Date(d.now()).toISOString().slice(0, 13)}`, RULES.globalHour);

    if (m === "POST" && path === "/boards") {
      await limit(`create:${ip}`, RULES.createHour);
      const body = await readJson(req, CreateBody);
      return json(201, await store.create(body.board, d.now()));
    }
    if (m === "GET" && path === "/board") {
      const a = await access(req, ip);
      const voter = req.headers.get("x-voter");
      const loaded = await store.load(a.boardId, voter && VOTER_RE.test(voter) ? voter : undefined);
      return json(200, { ...loaded, role: a.role });
    }
    if (m === "PUT" && path === "/board/edits") {
      const a = await access(req, ip, "owner");
      const body = await readJson(req, EditsBody);
      return json(200, { version: await store.applyEdits(a.boardId, body.version, body.edits, d.now()) });
    }
    if (m === "POST" && path === "/board/votes") {
      const a = await access(req, ip);
      await limit(`votes:${ip}`, RULES.votesHour);
      const body = await readJson(req, VoteBody);
      await store.vote(a.boardId, body.optionId, body.voterId, body.name, body.value, d.now());
      return json(200, { ok: true });
    }
    if (m === "POST" && path === "/board/rotate") {
      const a = await access(req, ip, "owner");
      const body = await readJson(req, RotateBody);
      return json(200, { token: await store.rotate(a.boardId, body.which) });
    }
    if (m === "DELETE" && path === "/board") {
      const a = await access(req, ip, "owner");
      await store.delete(a.boardId);
      return json(204, null);
    }
    if (m === "POST" && path === "/ai/catalog") {
      const body = await readJson(req, CatalogBody);
      if (isTable(body.text)) throw new HttpError(400, "table_paste", "a table is parsed in the browser");
      await limit(`extract-h:${ip}`, RULES.extractHour);
      await limit(`extract-d:${ip}`, RULES.extractDay);
      const out = await runCatalog(steps(ip, "catalog"), body.text);
      const ticket = sign(secret, { id: randomUUID(), ph: sha256Hex(body.text), ch: sha256Hex(JSON.stringify(out.catalog)), exp: d.now() + 30 * 60_000 } satisfies Ticket);
      return json(200, { ...out, ticket });
    }
    if (m === "POST" && path === "/ai/option") {
      const body = await readJson(req, OptionBody);
      const t = verify<Ticket>(secret, body.ticket);
      if (!t || t.exp < d.now() || t.ph !== sha256Hex(body.text) || t.ch !== sha256Hex(JSON.stringify(body.catalog))) throw new HttpError(403, "bad_ticket");
      if (!body.text.includes(body.segment)) throw new HttpError(403, "segment_not_in_paste");
      await limit(`ticket:${t.id}`, RULES.ticketOptions);
      return json(200, { option: await runOption(steps(ip, "option"), body.segment, body.catalog) });
    }
    if (m === "POST" && path === "/ai/filters") {
      const a = await access(req, ip);
      await limit(`filters:${a.boardId}`, RULES.filtersBoardHour);
      const body = await readJson(req, FiltersBody);
      const { board } = await store.load(a.boardId);
      if (board.catalog.length === 0) throw new HttpError(400, "no_catalog");
      return json(200, await runFilters(steps(ip, "filters"), body.request, board.catalog));
    }
    if (m === "POST" && path === "/geocode") {
      await access(req, ip, "owner");
      await limit(`geocode:${ip}`, RULES.geocodeHour);
      const body = await readJson(req, GeocodeBody);
      return json(200, await geocode({
        db: d.db, fetch: d.fetch, now: d.now, sleep: d.sleep,
        url: d.env.GEOCODER_URL ?? "https://nominatim.openstreetmap.org",
        userAgent: d.env.GEOCODER_USER_AGENT ?? "shortlist-board/0.1",
      }, body.address));
    }
    throw new HttpError(404, "no_route");
  }

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    // A rewrite may pass the route as ?route=… (vercel.json); otherwise use the path.
    const path = url.searchParams.has("route") ? `/${url.searchParams.get("route")}` : url.pathname.replace(/^\/api/, "");
    try {
      if (!secret) throw new HttpError(503, "not_configured");
      return await route(req, path);
    } catch (e) {
      const he = e instanceof HttpError ? e : e instanceof StoreError ? storeError(e) : aiError(e);
      if (he) {
        log("http_error", { route: path, status: he.status, code: he.code });
        return json(he.status, { error: he.code, message: he.message });
      }
      log("http_500", { route: path, error: e instanceof Error ? e.name : "Error" });
      return json(500, { error: "server_error", message: "something went wrong" });
    }
  };
}

export const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The production entry: env from the process, Postgres from DATABASE_URL, migrations once per cold start. */
export function vercelHandler(
  env: Record<string, string | undefined> = process.env,
  makeDb: (url: string) => SqlExecutor = postgresExecutor,
): (req: Request) => Promise<Response> {
  if (!env.DATABASE_URL) return async () => json(503, { error: "not_configured", message: "DATABASE_URL is not set" });
  const db = makeDb(env.DATABASE_URL);
  let ready: Promise<boolean> | undefined;
  const handler = createHandler({
    db,
    env,
    fetch: globalThis.fetch as unknown as Deps["fetch"],
    now: () => Date.now(),
    sleep: realSleep,
  });

  async function prepareDatabase(): Promise<boolean> {
    try {
      // The schema statements are idempotent, so retry once after a startup disconnect.
      await migrate(db).catch(() => migrate(db));
      return true;
    } catch (error) {
      ready = undefined;
      log("db_init_failed", { status: 503, error: error instanceof Error ? error.name : "Error" });
      return false;
    }
  }

  return async (req) => {
    if (!(await (ready ??= prepareDatabase()))) {
      return json(503, { error: "database_unavailable", message: "The database is unavailable. Try again shortly." });
    }
    return handler(req);
  };
}
