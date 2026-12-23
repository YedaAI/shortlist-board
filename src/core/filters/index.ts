// Filter evaluation and side-by-side comparison. Pure and fast: it runs in the
// browser on every chip change (spec: a filter change updates in ≤ 200 ms).
// An option with no value for a filtered attribute stays visible and is marked
// "unknown" — it is never hidden silently (ARCHITECTURE.md, Data model).
import { cellOf, IsoDate, type Attribute, type BoardContent, type Filter, type Op, type OptionId, type Value } from "../board/index.js";

export type { Filter, Op } from "../board/index.js";
export { OPS, FilterSchema } from "../board/index.js";

const ORDER_OPS: readonly Op[] = ["lt", "lte", "gt", "gte"];

/** Server-side and client-side filter check (H1): known attribute, op fits the type, value fits the type. */
export function validFilter(f: Pick<Filter, "attr" | "op" | "value">, catalog: Attribute[]): boolean {
  const a = catalog.find((x) => x.key === f.attr);
  if (!a) return false;
  const isPair = Array.isArray(f.value);
  switch (a.type) {
    case "number":
    case "money":
      if (f.op === "contains") return false;
      if (f.op === "between") return isPair && (f.value as [number, number])[0] <= (f.value as [number, number])[1];
      return typeof f.value === "number";
    case "bool":
      return (f.op === "eq" || f.op === "neq") && typeof f.value === "boolean";
    case "date":
    case "date_range":
      return (ORDER_OPS.includes(f.op) || f.op === "eq" || f.op === "neq") && typeof f.value === "string" && IsoDate.safeParse(f.value).success;
    default: // text, location, list
      return (f.op === "eq" || f.op === "neq" || f.op === "contains") && typeof f.value === "string";
  }
}

const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

type Scalar = number | string | boolean | string[];

/** The comparable part of a value: a number, an ISO date, a bool, folded text, or a list. */
export function scalarOf(v: Value): Scalar {
  switch (v.t) {
    case "number":
      return v.n;
    case "money":
      return v.amount;
    case "date":
      return v.iso;
    case "date_range":
      return v.from;
    case "bool":
      return v.b;
    case "text":
      return fold(v.s);
    case "location":
      return fold(v.address);
    case "list":
      return v.items.map(fold);
  }
}

function cmp(a: number | string, b: number | string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Does one known value pass one filter? */
export function matches(v: Value, f: Pick<Filter, "op" | "value">): boolean {
  const s = scalarOf(v);
  if (Array.isArray(s)) {
    const want = fold(String(f.value));
    const hit = f.op === "contains" ? s.some((x) => x.includes(want)) : s.includes(want);
    return f.op === "neq" ? !hit : hit;
  }
  if (typeof s === "boolean") return f.op === "eq" ? s === f.value : s !== f.value;
  if (f.op === "between") {
    const [lo, hi] = f.value as [number, number];
    return (s as number) >= lo && (s as number) <= hi;
  }
  const want = typeof s === "string" && typeof f.value === "string" ? fold(f.value) : (f.value as number | string);
  const c = cmp(s, want);
  switch (f.op) {
    case "lt":
      return c < 0;
    case "lte":
      return c <= 0;
    case "gt":
      return c > 0;
    case "gte":
      return c >= 0;
    case "eq":
      return c === 0;
    case "neq":
      return c !== 0;
    default: // contains
      return (s as string).includes(want as string);
  }
}

export interface Evaluation {
  visible: OptionId[];
  unknown: Record<OptionId, string[]>;
}

/**
 * Apply filters. Invalid filters are ignored. An option with no value for a filtered
 * attribute stays visible (unless hideUnknown) and lists that attribute in `unknown`.
 */
export function evaluate(
  b: Pick<BoardContent, "catalog" | "options">,
  filters: Filter[],
  o: { hideUnknown?: boolean } = {},
): Evaluation {
  const active = filters.filter((f) => validFilter(f, b.catalog));
  const visible: OptionId[] = [];
  const unknown: Record<OptionId, string[]> = {};
  for (const opt of b.options) {
    let pass = true;
    const missing: string[] = [];
    for (const f of active) {
      const v = cellOf(opt, f.attr)?.value ?? null;
      if (v === null) {
        if (!missing.includes(f.attr)) missing.push(f.attr);
        continue;
      }
      if (!matches(v, f)) {
        pass = false;
        break;
      }
    }
    if (!pass) continue;
    if (missing.length) {
      if (o.hideUnknown) continue;
      unknown[opt.id] = missing;
    }
    visible.push(opt.id);
  }
  return { visible, unknown };
}

export interface Comparison {
  rows: { attr: string; best: OptionId[] }[];
}

/**
 * Side-by-side rows for 2–5 options. `best` marks the options with the best value in a
 * row when the attribute says which way is better. Money compares only within one currency.
 */
export function compare(b: Pick<BoardContent, "catalog" | "options">, ids: OptionId[]): Comparison {
  const opts = ids.map((id) => b.options.find((o) => o.id === id)).filter((o) => o !== undefined);
  const rows = b.catalog.map((a) => {
    if (!a.better || !["number", "money", "date"].includes(a.type)) return { attr: a.key, best: [] };
    const vals = opts
      .map((o) => ({ id: o.id, v: cellOf(o, a.key)?.value ?? null }))
      .filter((x): x is { id: string; v: Value } => x.v !== null);
    if (vals.length < 2) return { attr: a.key, best: [] };
    if (a.type === "money" && new Set(vals.map((x) => (x.v as { currency: string }).currency)).size > 1) return { attr: a.key, best: [] };
    const nums = vals.map((x) => ({ id: x.id, s: scalarOf(x.v) as number | string }));
    const pick = nums.reduce((best, x) => (cmp(x.s, best) * (a.better === "lower" ? -1 : 1) > 0 ? x.s : best), nums[0]!.s);
    const best = nums.filter((x) => x.s === pick).map((x) => x.id);
    return { attr: a.key, best: best.length === nums.length ? [] : best };
  });
  return { rows };
}
