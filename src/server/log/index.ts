// Allowlist logger (M3): only the fields below are written. Never the paste, a cell,
// a token, a key, a voter name or a raw IP. Strings are cut to 64 characters.

const ALLOWED = new Set([
  "route", "status", "code", "kind", "model", "ms", "count", "inputTokens", "outputTokens",
  "usd", "reservedUsd", "row", "state", "event", "error",
]);

export type LogSink = (line: string) => void;
let sink: LogSink = (line) => console.log(line);

/** Tests swap the sink to read what was written. */
export function setLogSink(s: LogSink): LogSink {
  const prev = sink;
  sink = s;
  return prev;
}

export function log(event: string, fields: Record<string, unknown> = {}): void {
  const out: Record<string, unknown> = { event: event.slice(0, 64) };
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED.has(k)) continue;
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 64);
  }
  sink(JSON.stringify(out));
}
