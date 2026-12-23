// The demo-key LlmClient. Only this module reads ANTHROPIC_API_KEY. The timeout
// (50 s) stays under the function's maximum duration (H2), so the guard settles a
// timed-out call itself instead of losing it to a function kill.
import { httpLlmClient, type FetchFn, type LlmClient } from "../../core/ai/index.js";

export function demoClient(env: Record<string, string | undefined>, fetchFn: FetchFn): LlmClient | null {
  const key = env.ANTHROPIC_API_KEY;
  if (!key) return null;
  return httpLlmClient({ apiKey: key, fetch: fetchFn, timeoutMs: 50_000, retries: 1 });
}
