// A scripted LlmClient (the "cassette fake" of ARCHITECTURE.md). Each call goes to
// a handler that sees the request and returns JSON or throws.
import type { LlmClient, LlmRequest, Usage } from "../../src/core/ai";

export const USAGE: Usage = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 };

export type Step = "catalog" | "option" | "filters";
export function stepOf(r: LlmRequest): Step {
  if (r.system.startsWith("You build the attribute catalog")) return "catalog";
  if (r.system.startsWith("You extract")) return "option";
  return "filters";
}

export function scriptedLlm(handler: (r: LlmRequest, step: Step) => unknown | Promise<unknown>): LlmClient & { calls: LlmRequest[] } {
  const calls: LlmRequest[] = [];
  return {
    calls,
    async complete(r) {
      calls.push(r);
      return { json: await handler(r, stepOf(r)), usage: USAGE };
    },
  };
}

/** The segment text inside <pasted_text> of an option request. */
export function segmentOf(r: LlmRequest): string {
  return r.user.split("<pasted_text>\n")[1]!.split("\n</pasted_text>")[0]!;
}

export const wire = (value: unknown, span: string) => ({ found: true, value, span });
export const none = { found: false, value: "", span: "" };
