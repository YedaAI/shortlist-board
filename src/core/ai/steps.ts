// The three model steps and extractBoard(). Each step: build the prompt → call the
// LlmClient → zod re-parse → (option step) provenance check per cell → core types.
// The server endpoints and the browser (BYOK) run this same code, so the checks hold
// in both modes (H1).
import { z } from "zod";
import {
  AttributeSchema, IsoDate, LIMITS, MONEY_PER, newId,
  type Attribute, type AttrType, type Cell, type Filter, type Option, type Value,
} from "../board/index.js";
import { FilterSchema, validFilter } from "../filters/index.js";
import { isTable, parseTable, tableToOptions } from "../table/index.js";
import type { LlmClient } from "./llm.js";
import { checkProvenance } from "./provenance.js";
import {
  CATALOG_SYSTEM, MAX_TOKENS, catalogSchema, catalogUser, filtersSchema, filtersSystem, filtersUser,
  optionSchema, optionSystem, optionUser, type CatalogEntry,
} from "./prompts.js";
import { segmentText } from "./text.js";

export interface StepConfig {
  llm: LlmClient;
  model: string;
  effort: "low" | "medium" | "high";
  /** ISO date for relative dates in the paste. */
  today: string;
}

export interface FilterProposal {
  filters: Filter[];
  unmapped: string[];
}

/** What a step implementation reports. Codes other than "failed" stop an extraction. */
export type AiErrorCode = "failed" | "cap_reached" | "unavailable" | "rate_limited" | "auth";
export class AiStepError extends Error {
  constructor(public readonly code: AiErrorCode, message: string = code) {
    super(message);
    this.name = "AiStepError";
  }
}

const strip = (s: string, max: number) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").slice(0, max); // eslint-disable-line no-control-regex

// ---------------- Catalog ----------------

const CatalogRaw = z.object({ attributes: z.array(z.unknown()), anchors: z.array(z.string()) });

/** Server caps (H1): ≤ 12 attributes, label ≤ 40 chars, unique valid keys, ≤ 30 anchors. */
export function cleanCatalog(raw: unknown[]): Attribute[] {
  const out: Attribute[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    const a = AttributeSchema.safeParse({
      key: o.key,
      label: typeof o.label === "string" ? strip(o.label, LIMITS.label) : o.label,
      type: o.type,
      ...(typeof o.unit === "string" && o.unit !== "" ? { unit: strip(o.unit, LIMITS.unit) } : {}),
      ...(o.better === "lower" || o.better === "higher" ? { better: o.better } : {}),
    });
    if (!a.success || seen.has(a.data.key)) continue;
    seen.add(a.data.key);
    out.push(a.data);
    if (out.length === LIMITS.attributes) break;
  }
  return out;
}

export async function runCatalog(c: StepConfig, paste: string): Promise<{ catalog: Attribute[]; anchors: string[] }> {
  const r = await c.llm.complete({ model: c.model, effort: c.effort, system: CATALOG_SYSTEM, user: catalogUser(paste), schema: catalogSchema(), maxTokens: MAX_TOKENS.catalog });
  const p = CatalogRaw.safeParse(r.json);
  if (!p.success) throw new AiStepError("failed", "catalog output failed the re-parse");
  const catalog = cleanCatalog(p.data.attributes);
  if (catalog.length === 0) throw new AiStepError("failed", "catalog has no valid attribute");
  return { catalog, anchors: p.data.anchors.slice(0, LIMITS.options).map((a) => a.slice(0, 200)) };
}

// ---------------- Option ----------------

const RawMoney = z.object({ amount: z.number().finite(), currency: z.string().regex(/^[A-Za-z]{3}$/), per: z.enum(MONEY_PER).nullable() });
const RAW: Record<AttrType, z.ZodType> = {
  number: z.number().finite(),
  money: RawMoney,
  text: z.string().max(LIMITS.text),
  bool: z.boolean(),
  date: IsoDate,
  date_range: z.object({ from: IsoDate, to: IsoDate }),
  location: z.string().max(LIMITS.text),
  list: z.array(z.string().max(LIMITS.listItem)).max(LIMITS.listItems),
};

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Wire cell {found, value, span} → {value, span} with nulls restored. */
export function fromWire(raw: unknown): { value: unknown; span: string | null } | null {
  if (!isObj(raw)) return null;
  const span = typeof raw.span === "string" && raw.span !== "" ? raw.span : null;
  if (raw.found === false) return { value: null, span: null };
  let value = raw.value;
  if (isObj(value) && value.per === "none") value = { ...value, per: null };
  return { value, span };
}

/** Raw model value (already re-parsed) → tagged core Value. */
export function toValue(type: AttrType, v: unknown): Value {
  switch (type) {
    case "number":
      return { t: "number", n: v as number };
    case "money": {
      const m = v as z.infer<typeof RawMoney>;
      return { t: "money", amount: m.amount, currency: m.currency.toUpperCase(), ...(m.per ? { per: m.per } : {}) };
    }
    case "text":
      return { t: "text", s: strip(v as string, LIMITS.text) };
    case "bool":
      return { t: "bool", b: v as boolean };
    case "date":
      return { t: "date", iso: v as string };
    case "date_range":
      return { t: "date_range", ...(v as { from: string; to: string }) };
    case "location":
      return { t: "location", address: strip(v as string, LIMITS.text) };
    case "list":
      return { t: "list", items: (v as string[]).map((s) => strip(s, LIMITS.listItem)) };
  }
}

/** Re-parse + provenance check for one cell. Exported for the server's save check (L3). */
export function checkCell(type: AttrType, raw: { value: unknown; span: string | null } | null, segment: string): Cell {
  if (raw === null || raw.value === null || raw.value === undefined) return { value: null, by: "ai" };
  const v = RAW[type].safeParse(raw.value);
  if (!v.success) return { value: null, by: "ai" };
  const span = raw.span === null ? undefined : raw.span.slice(0, LIMITS.span);
  if (!checkProvenance(type, v.data, raw.span, segment)) return { value: null, by: "ai", check: true, ...(span ? { span } : {}) };
  return { value: toValue(type, v.data), by: "ai", span: span! };
}

/** Tagged Value → the raw shape the provenance check reads. */
export function rawOf(v: Value): unknown {
  switch (v.t) {
    case "number":
      return v.n;
    case "money":
      return { amount: v.amount };
    case "text":
      return v.s;
    case "bool":
      return v.b;
    case "date":
      return v.iso;
    case "date_range":
      return { from: v.from, to: v.to };
    case "location":
      return v.address;
    case "list":
      return v.items;
  }
}

/**
 * L3: the client labels a cell "ai" or "table" on save. The server checks that label:
 * the span must sit in the option's stored sourceText and hold the value, or the
 * value becomes null with check: true. "user" cells are the owner's own words.
 */
export function verifyCells(catalog: Attribute[], o: Option): Option {
  const types = new Map(catalog.map((a) => [a.key, a.type]));
  const cells: Record<string, Cell> = {};
  for (const [k, c] of Object.entries(o.cells)) {
    const t = types.get(k);
    if (c.by === "user" || c.value === null || t === undefined || checkProvenance(t, rawOf(c.value), c.span ?? null, o.sourceText)) cells[k] = c;
    else cells[k] = { value: null, by: c.by, check: true };
  }
  return { ...o, cells };
}

const cap = (xs: unknown): string[] =>
  (Array.isArray(xs) ? xs : []).filter((x): x is string => typeof x === "string").slice(0, LIMITS.prosCons).map((s) => strip(s, LIMITS.proCon));

export function fallbackTitle(segment: string): string {
  return strip(segment.trim().split("\n", 1)[0]!.trim(), LIMITS.title) || "Untitled";
}

export async function runOption(c: StepConfig, segment: string, catalog: Attribute[]): Promise<Option> {
  const r = await c.llm.complete({
    model: c.model, effort: c.effort, system: optionSystem(c.today), user: optionUser(segment, catalog), schema: optionSchema(catalog), maxTokens: MAX_TOKENS.option,
  });
  if (!isObj(r.json)) throw new AiStepError("failed", "option output is not an object");
  const raw = r.json;
  const rawCells = isObj(raw.cells) ? raw.cells : {};
  const cells: Record<string, Cell> = {};
  for (const a of catalog) cells[a.key] = checkCell(a.type, Object.hasOwn(rawCells, a.key) ? fromWire(rawCells[a.key]) : null, segment);
  const t = checkCell("text", fromWire(raw.title), segment);
  const title = t.value?.t === "text" ? strip(t.value.s, LIMITS.title) : fallbackTitle(segment);
  return { id: newId(), title, cells, pros: cap(raw.pros), cons: cap(raw.cons), sourceText: segment.slice(0, LIMITS.sourceText) };
}

// ---------------- Filters ----------------

const FiltersRaw = z.object({ filters: z.array(z.unknown()), unmapped: z.array(z.string()) });
const RawFilter = FilterSchema.pick({ attr: true, op: true, value: true }).extend({ phrase: z.string().optional() });

export async function runFilters(c: StepConfig, request: string, catalog: CatalogEntry[]): Promise<FilterProposal> {
  if (request.length > LIMITS.request) throw new AiStepError("failed", "request is over 300 characters");
  const r = await c.llm.complete({
    model: c.model, effort: c.effort, system: filtersSystem(c.today), user: filtersUser(request, catalog), schema: filtersSchema(catalog), maxTokens: MAX_TOKENS.filters,
  });
  const p = FiltersRaw.safeParse(r.json);
  if (!p.success) throw new AiStepError("failed", "filters output failed the re-parse");
  const filters: Filter[] = [];
  for (const raw of p.data.filters) {
    const f = RawFilter.safeParse(raw);
    if (!f.success || !validFilter(f.data, catalog)) continue;
    filters.push({ id: newId(), attr: f.data.attr, op: f.data.op, value: f.data.value, by: "ai", ...(f.data.phrase ? { phrase: strip(f.data.phrase, LIMITS.phrase) } : {}) });
  }
  return { filters: filters.slice(0, LIMITS.filters), unmapped: p.data.unmapped.slice(0, 10).map((s) => strip(s, LIMITS.phrase)) };
}

// ---------------- AiSteps + extractBoard ----------------

/** One seam, two adapters: localSteps (a direct LlmClient) and the web's remoteSteps (demo endpoints). */
export interface AiSteps {
  catalog(text: string): Promise<{ catalog: Attribute[]; anchors: string[] }>;
  option(segment: string, catalog: Attribute[]): Promise<Option>;
  filters(request: string, catalog: Attribute[]): Promise<FilterProposal>;
}

export function localSteps(c: StepConfig): AiSteps {
  return {
    catalog: (text) => runCatalog(c, text),
    option: (segment, catalog) => runOption(c, segment, catalog),
    filters: (request, catalog) => runFilters(c, request, catalog),
  };
}

export type ExtractEvent =
  | { type: "table"; catalog: Attribute[]; options: Option[] }
  | { type: "catalog"; catalog: Attribute[]; count: number; missing: number }
  | { type: "option"; index: number; option: Option }
  | { type: "option_failed"; index: number; segment: string; error: string }
  | { type: "failed"; code: AiErrorCode; error: string }
  | { type: "done" };

const errCode = (e: unknown): AiErrorCode => (e instanceof AiStepError ? e.code : "failed");
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The deep module: table check, catalog, segmentation, parallel option calls (rows
 * stream out as they finish), and early stop when the cap is reached or access fails.
 */
export async function* extractBoard(text: string, steps: AiSteps, o: { concurrency: number }): AsyncGenerator<ExtractEvent> {
  if (text.length > LIMITS.pasteChars) {
    yield { type: "failed", code: "failed", error: "paste is over 40,000 characters" };
    return;
  }
  if (isTable(text)) {
    // isTable() already parsed it within the limits, so this cannot throw.
    yield { type: "table", ...tableToOptions(parseTable(text)) };
    yield { type: "done" };
    return;
  }
  let cat: { catalog: Attribute[]; anchors: string[] };
  try {
    cat = await steps.catalog(text);
  } catch (e) {
    yield { type: "failed", code: errCode(e), error: errMsg(e) };
    return;
  }
  const { segments, missing } = segmentText(text, cat.anchors);
  if (segments.length === 0) {
    yield { type: "failed", code: "failed", error: "no option start was found in the paste" };
    return;
  }
  yield { type: "catalog", catalog: cat.catalog, count: segments.length, missing: missing.length };

  type Done = { index: number; option?: Option; error?: unknown };
  const running = new Map<number, Promise<Done>>();
  let next = 0;
  let stopped: unknown = null;
  const launch = () => {
    const index = next++;
    running.set(
      index,
      steps.option(segments[index]!, cat.catalog).then(
        (option) => ({ index, option }),
        (error: unknown) => ({ index, error }),
      ),
    );
  };
  while (next < segments.length && running.size < o.concurrency) launch();
  while (running.size) {
    const d = await Promise.race(running.values());
    running.delete(d.index);
    if (d.option) yield { type: "option", index: d.index, option: d.option };
    else if (errCode(d.error) === "failed") yield { type: "option_failed", index: d.index, segment: segments[d.index]!, error: errMsg(d.error) };
    else stopped ??= d.error;
    if (stopped === null && next < segments.length) launch();
  }
  if (stopped !== null) yield { type: "failed", code: errCode(stopped), error: errMsg(stopped) };
  else yield { type: "done" };
}
