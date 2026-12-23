// Model pin and price table (ADR-0006). A pin change is one line here plus a paid
// eval run; the eval-freshness test fails until evals/results/latest.json matches.
import type { Usage } from "./llm.js";

/** Pinned 2026-11-20 from the 3-model prototype: passes every bar at the lowest cost. */
export const MODEL_PIN = "claude-haiku-5-5";
export const EFFORT = "low" as const;

/** USD per 1M tokens. Source: owner brief, 2026-11-16. Thinking bills as output. */
export const PRICES_AS_OF = "2026-11-16";
export const PRICES: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

export function priceOf(model: string): { input: number; output: number } {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for model ${model}`);
  return p;
}

/** Actual cost. Cache writes bill at 1.25× input, cache reads at 0.1× input. */
export function costUsd(model: string, u: Usage): number {
  const p = priceOf(model);
  return (u.inputTokens * p.input + u.cacheWriteTokens * p.input * 1.25 + u.cacheReadTokens * p.input * 0.1 + u.outputTokens * p.output) / 1e6;
}

/**
 * Worst case for one call (M6): input over-estimated as one token per 2 characters of
 * system + user + schema text, plus 600 tokens of wrapper; output is the full max_tokens.
 */
export function worstCaseUsd(model: string, inputChars: number, maxTokens: number): number {
  const p = priceOf(model);
  return ((Math.ceil(inputChars / 2) + 600) * p.input + maxTokens * p.output) / 1e6;
}
