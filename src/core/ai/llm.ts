// The LlmClient seam and one fetch-based Anthropic adapter that both runtimes use:
// the server with the demo key, and the browser with the user's own key (BYOK).
// fetch is injected, so this file does no I/O of its own (ADR-0008).
// Request shape (ADR-0006): output_config { effort, format: json_schema }. No forced
// tool_choice, no temperature, no thinking parameter.

export interface Usage {
  inputTokens: number;
  outputTokens: number; // includes thinking tokens
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface LlmRequest {
  model: string;
  effort: "low" | "medium" | "high";
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens: number;
}

export interface LlmResult {
  json: unknown;
  usage: Usage;
}

export interface LlmClient {
  complete(r: LlmRequest): Promise<LlmResult>;
}

/** The provider answered with an error status. 400/401/429 are surely not billed (H2). */
export class LlmHttpError extends Error {
  constructor(public readonly status: number) {
    super(`model call failed with HTTP ${status}`);
    this.name = "LlmHttpError";
  }
}

/** The call returned and was billed, but gave no usable JSON (refusal, max_tokens, bad JSON). */
export class StepOutputError extends Error {
  constructor(message: string, public readonly usage: Usage) {
    super(message);
    this.name = "StepOutputError";
  }
}

/** Timeout or network failure after the request may have reached the provider. */
export class LlmTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmTransportError";
  }
}

/** Statuses after which the provider surely did not bill (state model demo-spend-reservation, T9). */
export const NOT_BILLED_STATUSES: readonly number[] = [400, 401, 429];

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  status: number;
  json(): Promise<unknown>;
}>;

export interface HttpClientOptions {
  apiKey: string;
  fetch: FetchFn;
  /** Adds the header that the provider requires for a direct browser call. */
  browser?: boolean;
  baseUrl?: string;
  timeoutMs?: number;
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface WireMessage {
  content?: { type: string; text?: string }[];
  stop_reason?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
}

function toUsage(u: WireMessage["usage"]): Usage {
  return {
    inputTokens: u?.input_tokens ?? 0,
    outputTokens: u?.output_tokens ?? 0,
    cacheReadTokens: u?.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u?.cache_creation_input_tokens ?? 0,
  };
}

const RETRY_STATUSES = [429, 500, 502, 503, 504, 529];

/** The key goes only into the x-api-key header. No error message holds it. */
export function httpLlmClient(o: HttpClientOptions): LlmClient {
  const base = o.baseUrl ?? "https://api.anthropic.com";
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = o.retries ?? 2;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-api-key": o.apiKey,
    "anthropic-version": "2023-06-01",
  };
  if (o.browser) headers["anthropic-dangerous-direct-browser-access"] = "true";
  return {
    async complete(r) {
      const body = JSON.stringify({
        model: r.model,
        max_tokens: r.maxTokens,
        system: r.system,
        messages: [{ role: "user", content: r.user }],
        output_config: { effort: r.effort, format: { type: "json_schema", schema: r.schema } },
      });
      let res: { status: number; json(): Promise<unknown> } | undefined;
      for (let attempt = 0; ; attempt++) {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 60_000);
        try {
          res = await o.fetch(`${base}/v1/messages`, { method: "POST", headers, body, signal: ac.signal });
        } catch (e) {
          throw new LlmTransportError(ac.signal.aborted ? "model call timed out" : `model call failed: ${(e as Error).name}`);
        } finally {
          clearTimeout(timer);
        }
        if (res.status >= 200 && res.status < 300) break;
        if (!RETRY_STATUSES.includes(res.status) || attempt >= retries) throw new LlmHttpError(res.status);
        await sleep(500 * 2 ** attempt);
      }
      const msg = (await res.json()) as WireMessage;
      const usage = toUsage(msg.usage);
      if (msg.stop_reason === "refusal") throw new StepOutputError("refusal", usage);
      if (msg.stop_reason === "max_tokens") throw new StepOutputError("hit max_tokens", usage);
      const text = (msg.content ?? [])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
      try {
        return { json: JSON.parse(text), usage };
      } catch {
        throw new StepOutputError("output is not JSON", usage);
      }
    },
  };
}
