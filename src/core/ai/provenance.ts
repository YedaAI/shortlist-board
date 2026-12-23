// Provenance check (ARCHITECTURE.md extraction step 3): the span must be a verbatim
// substring of the segment, and the value must come from the span. A failed check
// makes the cell `value: null, check: true` — an invented value never reaches the board.
import type { AttrType } from "../board/index.js";
import { fold } from "./text.js";

const WORD_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Every number a span could mean: "1.950" → 1950 and 1.95; "6,50" → 6.5; "175k" → 175000. */
export function numberCandidates(span: string): number[] {
  const out: number[] = [];
  const re = /\d+(?:[.,\u00a0 ]\d+)*(\s?[kK](?![a-zA-Z]))?/g;
  for (const m of span.matchAll(re)) {
    const k = m[1] ? 1000 : 1;
    const body = m[1] ? m[0].slice(0, m[0].length - m[1].length) : m[0];
    out.push(Number(body.replace(/[^\d]/g, "")) * k);
    const last = body.match(/[.,](\d+)$/);
    if (last) out.push(Number(`${body.slice(0, body.length - last[0].length).replace(/[^\d]/g, "")}.${last[1]}`) * k);
    for (const part of body.split(/[.,\u00a0 ]/)) out.push(Number(part) * k);
  }
  for (const w of fold(span).split(/[^a-z]+/)) if (Object.hasOwn(WORD_NUMBERS, w)) out.push(WORD_NUMBERS[w]!);
  return out;
}

function numberInSpan(n: number, span: string): boolean {
  return numberCandidates(span).some((c) => (n === 0 ? c === 0 : Math.abs(c - n) <= 0.005 * Math.abs(n)));
}

const tokens = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function tokensIn(value: string, span: string): boolean {
  const have = new Set(tokens(span));
  const need = tokens(value);
  return need.length > 0 && need.every((t) => have.has(t));
}

function dateInSpan(iso: string, span: string): boolean {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const nums = new Set((span.match(/\d+/g) ?? []).map(Number));
  if (nums.has(d) || nums.has(y)) return true;
  return new RegExp(`\\b${MONTHS[m - 1]}`).test(fold(span));
}

const collapse = (s: string) => s.replace(/\s+/g, " ");

/** Raw (model-shaped) values, one shape per type. */
export function checkProvenance(type: AttrType, value: unknown, span: string | null, segment: string): boolean {
  if (span === null || span.trim() === "") return false;
  if (!segment.includes(span) && !collapse(segment).includes(collapse(span))) return false;
  switch (type) {
    case "money":
      return numberInSpan((value as { amount: number }).amount, span);
    case "number":
      return numberInSpan(value as number, span);
    case "text":
    case "location":
      return tokensIn(value as string, span);
    case "bool":
      return true;
    case "date":
      return dateInSpan(value as string, span);
    case "date_range": {
      const r = value as { from: string; to: string };
      return dateInSpan(r.from, span) || dateInSpan(r.to, span);
    }
    case "list":
      return (value as string[]).every((item) => tokensIn(item, span));
  }
}
