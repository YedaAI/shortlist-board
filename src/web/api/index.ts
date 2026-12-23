// Browser API client and the remote AiSteps adapter (demo mode). Tokens go in the
// Authorization header only (ADR-0005). The demo key never reaches the browser.
import type { Attribute, BoardContent, Board, Edit, Option, Point } from "../../core/board";
import { AiStepError, type AiSteps, type FilterProposal } from "../../core/ai";

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface Tally {
  up: number;
  down: number;
}
export interface Loaded {
  board: Board;
  votes: Record<string, Tally>;
  mine: Record<string, 1 | -1>;
  role: "owner" | "viewer";
}
export interface Config {
  demoAi: boolean;
  model: string;
  tileUrl: string;
  tileAttribution: string;
  tileAttributionUrl: string;
}
export type GeocodeResult = { status: "resolved"; point: Point } | { status: "not_found" | "rate_limited" | "error" };

export function createApi(fetchFn: Fetch = (u, i) => fetch(u, i)) {
  async function call<T>(path: string, o: { method?: string; token?: string; body?: unknown; voter?: string } = {}): Promise<T> {
    const headers: Record<string, string> = {};
    if (o.body !== undefined) headers["content-type"] = "application/json";
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.voter) headers["x-voter"] = o.voter;
    const res = await fetchFn(`/api${path}`, {
      method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
      headers,
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
    });
    if (res.status === 204) return null as T;
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) throw new ApiError(res.status, data.error ?? "error", data.message ?? `request failed (${res.status})`);
    return data as T;
  }

  return {
    config: () => call<Config>("/config"),
    create: (board: BoardContent) => call<{ id: string; ownerToken: string; shareToken: string }>("/boards", { body: { board } }),
    load: (token: string, voter?: string) => call<Loaded>("/board", { token, ...(voter ? { voter } : {}) }),
    edit: (token: string, version: number, edits: Edit[]) => call<{ version: number }>("/board/edits", { method: "PUT", token, body: { version, edits } }),
    vote: (token: string, optionId: string, voterId: string, name: string, value: 1 | -1 | 0) =>
      call<{ ok: true }>("/board/votes", { token, body: { optionId, voterId, name, value } }),
    rotate: (token: string, which: "share" | "owner") => call<{ token: string }>("/board/rotate", { token, body: { which } }),
    remove: (token: string) => call<null>("/board", { method: "DELETE", token }),
    geocode: (token: string, address: string) => call<GeocodeResult>("/geocode", { token, body: { address } }),
    filters: (token: string, request: string) => call<FilterProposal>("/ai/filters", { token, body: { request } }),
    catalog: (text: string) => call<{ catalog: Attribute[]; anchors: string[]; ticket: string }>("/ai/catalog", { body: { text } }),
    option: (ticket: string, text: string, segment: string, catalog: Attribute[]) =>
      call<{ option: Option }>("/ai/option", { body: { ticket, text, segment, catalog } }),
  };
}
export type Api = ReturnType<typeof createApi>;

/** HTTP status → the AiStepError code that extractBoard understands. */
export function toAiError(e: unknown): AiStepError {
  if (!(e instanceof ApiError)) return new AiStepError("failed", e instanceof Error ? e.message : "request failed");
  const code = e.status === 402 ? "cap_reached" : e.status === 503 && e.code === "unavailable" ? "unavailable" : e.status === 429 ? "rate_limited" : "failed";
  return new AiStepError(code, e.message);
}

/** Demo-mode AiSteps: the catalog call returns a ticket that each option call carries (H1). */
export function remoteSteps(api: Api, boardToken?: string): AiSteps {
  let ticket = "";
  let text = "";
  const wrap = async <T>(p: Promise<T>): Promise<T> => {
    try {
      return await p;
    } catch (e) {
      throw toAiError(e);
    }
  };
  return {
    async catalog(t) {
      const r = await wrap(api.catalog(t));
      ticket = r.ticket;
      text = t;
      return { catalog: r.catalog, anchors: r.anchors };
    },
    async option(segment, catalog) {
      return (await wrap(api.option(ticket, text, segment, catalog))).option;
    },
    async filters(request) {
      if (!boardToken) throw new AiStepError("failed", "save the board first");
      return wrap(api.filters(boardToken, request));
    },
  };
}
