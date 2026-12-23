// Board model: the types every other module shares, the limits, and the two
// pure functions that keep a board valid — validateBoard() and applyEdit().
// Every write (AI output, a manual edit, a table import) passes validateBoard()
// on the server, so the browser is never trusted (ARCHITECTURE.md, H1/L3/L7).
import { z } from "zod";

export const LIMITS = {
  options: 30,
  attributes: 12,
  title: 80,
  boardTitle: 120,
  label: 40,
  unit: 20,
  text: 200,
  listItems: 10,
  listItem: 80,
  prosCons: 5,
  proCon: 80,
  span: 400,
  sourceText: 4000,
  filters: 20,
  phrase: 300,
  pasteChars: 40_000,
  request: 300,
  displayName: 40,
} as const;

export const ATTR_TYPES = ["number", "money", "text", "bool", "date", "date_range", "location", "list"] as const;
export type AttrType = (typeof ATTR_TYPES)[number];
export const MONEY_PER = ["night", "week", "month", "year", "hour", "person", "user_month", "one_time"] as const;
export const OPS = ["lt", "lte", "gt", "gte", "eq", "neq", "between", "contains"] as const;
export type Op = (typeof OPS)[number];

/** L7: no NUL or other C0 control characters (tab and newline are allowed). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
export const safeText = (max: number) =>
  z.string().max(max).refine((s) => !CONTROL.test(s), "control character");
const finite = z.number().finite();
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s)), "bad date");

export const AttributeSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  label: safeText(LIMITS.label).min(1),
  type: z.enum(ATTR_TYPES),
  unit: safeText(LIMITS.unit).optional(),
  better: z.enum(["lower", "higher"]).optional(),
});
export type Attribute = z.infer<typeof AttributeSchema>;

export const PointSchema = z.object({
  lat: finite.min(-90).max(90),
  lng: finite.min(-180).max(180),
  by: z.enum(["geocoder", "user"]),
});
export type Point = z.infer<typeof PointSchema>;

export const ValueSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("number"), n: finite }),
  z.object({ t: z.literal("money"), amount: finite, currency: z.string().regex(/^[A-Z]{3}$/), per: z.enum(MONEY_PER).optional() }),
  z.object({ t: z.literal("text"), s: safeText(LIMITS.text) }),
  z.object({ t: z.literal("bool"), b: z.boolean() }),
  z.object({ t: z.literal("date"), iso: IsoDate }),
  z.object({ t: z.literal("date_range"), from: IsoDate, to: IsoDate }),
  z.object({ t: z.literal("location"), address: safeText(LIMITS.text), point: PointSchema.optional() }),
  z.object({ t: z.literal("list"), items: z.array(safeText(LIMITS.listItem)).max(LIMITS.listItems) }),
]);
export type Value = z.infer<typeof ValueSchema>;

export const CellSchema = z.object({
  value: ValueSchema.nullable(),
  by: z.enum(["ai", "table", "user"]),
  span: safeText(LIMITS.span).optional(),
  check: z.literal(true).optional(),
});
export type Cell = z.infer<typeof CellSchema>;

export const IdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export type OptionId = string;

export const OptionSchema = z.object({
  id: IdSchema,
  title: safeText(LIMITS.title),
  cells: z.record(z.string(), CellSchema),
  pros: z.array(safeText(LIMITS.proCon)).max(LIMITS.prosCons),
  cons: z.array(safeText(LIMITS.proCon)).max(LIMITS.prosCons),
  sourceText: safeText(LIMITS.sourceText),
});
export type Option = z.infer<typeof OptionSchema>;

export const FilterValueSchema = z.union([finite, safeText(LIMITS.text), z.boolean(), z.tuple([finite, finite])]);
export const FilterSchema = z.object({
  id: IdSchema,
  attr: z.string(),
  op: z.enum(OPS),
  value: FilterValueSchema,
  by: z.enum(["ai", "user"]),
  phrase: safeText(LIMITS.phrase).optional(),
});
export type Filter = z.infer<typeof FilterSchema>;

export const BoardContentSchema = z.object({
  title: safeText(LIMITS.boardTitle),
  catalog: z.array(AttributeSchema).max(LIMITS.attributes),
  options: z.array(OptionSchema).max(LIMITS.options),
  filters: z.array(FilterSchema).max(LIMITS.filters),
});
/** What the browser sends and the store keeps. Server fields (id, version, dates) live beside it. */
export type BoardContent = z.infer<typeof BoardContentSchema>;

export interface Board extends BoardContent {
  id: string;
  version: number;
  lastEditedAt: string;
  expiresAt: string;
}

export const EditSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("set_cell"), option: IdSchema, attr: z.string(), value: ValueSchema.nullable() }),
  z.object({ kind: z.literal("set_title"), option: IdSchema, title: safeText(LIMITS.title) }),
  z.object({ kind: z.literal("add_options"), options: z.array(OptionSchema).max(LIMITS.options) }),
  z.object({ kind: z.literal("remove_option"), option: IdSchema }),
  z.object({ kind: z.literal("set_catalog"), catalog: z.array(AttributeSchema).max(LIMITS.attributes) }),
  z.object({ kind: z.literal("set_filters"), filters: z.array(FilterSchema).max(LIMITS.filters) }),
  z.object({ kind: z.literal("rename"), title: safeText(LIMITS.boardTitle) }),
]);
export type Edit = z.infer<typeof EditSchema>;

export class EditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EditError";
  }
}

/** Does the value's tag fit the attribute type? */
export function valueFits(type: AttrType, v: Value): boolean {
  return v.t === type;
}

export type Validation = { ok: true; board: BoardContent } | { ok: false; errors: string[] };

/**
 * Full check of a board's content: shape and caps (zod), then the cross-field rules:
 * unique keys, cells only for catalog keys and of the attribute's type, unique option
 * ids, and filters that name a catalog attribute.
 */
export function validateBoard(input: unknown): Validation {
  const parsed = BoardContentSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const b = parsed.data;
  const errors: string[] = [];
  const types = new Map<string, AttrType>();
  for (const a of b.catalog) {
    if (types.has(a.key)) errors.push(`catalog: duplicate key ${a.key}`);
    types.set(a.key, a.type);
  }
  const ids = new Set<string>();
  for (const o of b.options) {
    if (ids.has(o.id)) errors.push(`options: duplicate id ${o.id}`);
    ids.add(o.id);
    for (const [key, cell] of Object.entries(o.cells)) {
      const t = types.get(key);
      if (t === undefined) errors.push(`option ${o.id}: unknown attribute ${key}`);
      else if (cell.value !== null && !valueFits(t, cell.value)) errors.push(`option ${o.id}: ${key} is not ${t}`);
    }
  }
  for (const f of b.filters) if (!types.has(f.attr)) errors.push(`filters: unknown attribute ${f.attr}`);
  return errors.length ? { ok: false, errors } : { ok: true, board: b };
}

function findOption(b: BoardContent, id: string): number {
  const i = b.options.findIndex((o) => o.id === id);
  if (i < 0) throw new EditError(`no option ${id}`);
  return i;
}

/**
 * Apply one edit and return a new board. The result is validated, so an edit that
 * would break a rule throws EditError and the board stays as it was.
 */
export function applyEdit(b: BoardContent, e: Edit): BoardContent {
  let next: BoardContent;
  switch (e.kind) {
    case "set_cell": {
      const i = findOption(b, e.option);
      const o = b.options[i]!;
      const cell: Cell = { value: e.value, by: "user" };
      next = { ...b, options: b.options.map((x, j) => (j === i ? { ...o, cells: { ...o.cells, [e.attr]: cell } } : x)) };
      break;
    }
    case "set_title": {
      const i = findOption(b, e.option);
      next = { ...b, options: b.options.map((x, j) => (j === i ? { ...x, title: e.title } : x)) };
      break;
    }
    case "add_options":
      next = { ...b, options: [...b.options, ...e.options] };
      break;
    case "remove_option": {
      const i = findOption(b, e.option);
      next = { ...b, options: b.options.filter((_, j) => j !== i) };
      break;
    }
    case "set_catalog": {
      // Cells and filters for a removed attribute go with it.
      const keep = new Set(e.catalog.map((a) => a.key));
      const options = b.options.map((o) => ({
        ...o,
        cells: Object.fromEntries(Object.entries(o.cells).filter(([k]) => keep.has(k))),
      }));
      next = { ...b, catalog: e.catalog, options, filters: b.filters.filter((f) => keep.has(f.attr)) };
      break;
    }
    case "set_filters":
      next = { ...b, filters: e.filters };
      break;
    case "rename":
      next = { ...b, title: e.title };
      break;
  }
  const v = validateBoard(next);
  if (!v.ok) throw new EditError(v.errors.join("; "));
  return v.board;
}

/** Ids for options and filters. crypto.randomUUID is a global in browsers and Node 22. */
export function newId(): string {
  return crypto.randomUUID();
}

/** The cell for a key, safe against keys like "constructor" (L2). */
export function cellOf(o: Option, key: string): Cell | undefined {
  return Object.hasOwn(o.cells, key) ? o.cells[key] : undefined;
}
