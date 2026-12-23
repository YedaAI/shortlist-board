// Text helpers shared by provenance, segmentation and the prompts.

const EDGE_PUNCT = /^[\s.,;:!?'"()[\]{}]+|[\s.,;:!?'"()[\]{}]+$/g;

/** Lower-case, NFKC, collapse whitespace, trim surrounding punctuation. */
export function fold(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").replace(EDGE_PUNCT, "").trim();
}

/** L4: a paste must not close its own delimiter. */
export function escapeTag(text: string, tag: string): string {
  return text.split(`</${tag}>`).join(`<\\/${tag}>`);
}

export function unescapeTag(text: string, tag: string): string {
  return text.split(`<\\/${tag}>`).join(`</${tag}>`);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Exact search first, then a whitespace-tolerant search. Returns -1 when absent. */
export function findAnchor(text: string, anchor: string, from: number): number {
  const a = anchor.trim();
  if (a === "") return -1;
  const exact = text.indexOf(a, from);
  if (exact >= 0) return exact;
  const re = new RegExp(a.split(/\s+/).map(escapeRe).join("\\s+"), "g");
  re.lastIndex = from;
  const m = re.exec(text);
  return m ? m.index : -1;
}

/** Split a paste at verbatim anchors, in order. Missing anchors are reported, not fatal. */
export function segmentText(text: string, anchors: string[]): { segments: string[]; missing: string[] } {
  const starts: number[] = [];
  const missing: string[] = [];
  let from = 0;
  for (const a of anchors) {
    const at = findAnchor(text, a, from);
    if (at < 0) {
      missing.push(a);
      continue;
    }
    starts.push(at);
    from = at + 1;
  }
  const segments = starts.map((s, i) => text.slice(s, i + 1 < starts.length ? starts[i + 1]! : text.length));
  return { segments, missing };
}
