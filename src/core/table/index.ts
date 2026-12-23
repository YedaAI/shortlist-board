// Table paste: an in-house RFC 4180 CSV/TSV parser (no dependency) and column type
// inference. A table never goes to the model (ARCHITECTURE.md, extraction step 1).
// Limits (L7): ≤ 31 rows with the header, ≤ 40 columns, ≤ 2,000 chars a cell,
// ≤ 200 KB, no NUL byte. No formula is evaluated: cells are plain text.
import { LIMITS, newId, type Attribute, type AttrType, type Cell, type Option, type Value } from "../board/index.js";

export const TABLE_LIMITS = { rows: 31, cols: 40, cell: 2000, bytes: 200_000 } as const;

export class TableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TableError";
  }
}

export function detectDelimiter(text: string): "," | "\t" {
  const first = text.split("\n", 1)[0]!;
  return first.includes("\t") ? "\t" : ",";
}

/** Parse CSV or TSV into rows of cells. Throws TableError on a limit or a broken quote. */
export function parseTable(text: string, delim: "," | "\t" = detectDelimiter(text)): string[][] {
  if (text.length > TABLE_LIMITS.bytes) throw new TableError("table is over 200 KB");
  if (text.includes("\u0000")) throw new TableError("table holds a NUL byte");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const endCell = () => {
    if (cell.length > TABLE_LIMITS.cell) throw new TableError("a cell is over 2,000 characters");
    row.push(cell);
    cell = "";
    if (row.length > TABLE_LIMITS.cols) throw new TableError("table has over 40 columns");
  };
  const endRow = () => {
    endCell();
    if (!(row.length === 1 && row[0]!.trim() === "")) rows.push(row);
    if (rows.length > TABLE_LIMITS.rows) throw new TableError("table has over 30 data rows");
    row = [];
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) endCell();
    else if (ch === "\n") endRow();
    else if (ch !== "\r") cell += ch;
    i++;
  }
  if (quoted) throw new TableError("a quoted cell is not closed");
  if (cell !== "" || row.length) endRow();
  return rows;
}

/**
 * A paste is a table only when it looks like one, because prose often has commas:
 * ≥ 2 rows, ≥ 3 columns, the same column count in every row, no blank line between
 * rows, and a header row of short labels (not a price, not a number).
 */
export function isTable(text: string): boolean {
  const body = text.trim();
  if (/\n\s*\n/.test(body)) return false;
  const delim = detectDelimiter(body);
  let rows: string[][];
  try {
    rows = parseTable(body, delim);
  } catch {
    return false;
  }
  if (rows.length < 2) return false;
  const n = rows[0]!.length;
  if (n < 3 || rows.some((r) => r.length !== n)) return false;
  return rows[0]!.every((h) => {
    const t = h.trim();
    return t !== "" && t.length <= 40 && !/[$€£¥₪]\s?\d/.test(t) && !/^-?[\d.,\s]+$/.test(t);
  });
}

const CURRENCY_SIGNS: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₪": "ILS" };
const MONEY_RE = /^(?:([$€£¥₪])\s?|([A-Z]{3})\s)?(-?\d[\d,]*(?:\.\d+)?)(?:\s?([A-Z]{3}))?$/;

export function parseMoney(s: string): { amount: number; currency: string } | null {
  const m = MONEY_RE.exec(s.trim());
  if (!m) return null;
  const currency = m[1] ? CURRENCY_SIGNS[m[1]]! : (m[2] ?? m[4]);
  if (!currency) return null;
  return { amount: Number(m[3]!.replace(/,/g, "")), currency };
}

function parseNumber(s: string): number | null {
  const t = s.trim().replace(/,/g, "");
  return /^-?\d+(?:\.\d+)?$/.test(t) ? Number(t) : null;
}

function parseBool(s: string): boolean | null {
  const t = s.trim().toLowerCase();
  if (["yes", "true", "y"].includes(t)) return true;
  if (["no", "false", "n"].includes(t)) return false;
  return null;
}

const isIso = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) && !Number.isNaN(Date.parse(s.trim()));

/** The narrowest type that fits every non-empty cell in a column. */
export function inferType(cells: string[]): AttrType {
  const vals = cells.map((c) => c.trim()).filter((c) => c !== "");
  if (vals.length === 0) return "text";
  if (vals.every((v) => parseNumber(v) !== null)) return "number";
  if (vals.every((v) => parseMoney(v) !== null)) return "money";
  if (vals.every((v) => parseBool(v) !== null)) return "bool";
  if (vals.every(isIso)) return "date";
  return "text";
}

function toValue(type: AttrType, raw: string): Value | null {
  const s = raw.trim();
  if (s === "") return null;
  switch (type) {
    case "number":
      return { t: "number", n: parseNumber(s)! };
    case "money":
      return { t: "money", ...parseMoney(s)! };
    case "bool":
      return { t: "bool", b: parseBool(s)! };
    case "date":
      return { t: "date", iso: s };
    default:
      return { t: "text", s: s.slice(0, LIMITS.text) };
  }
}

export function keyOf(header: string, taken: Set<string>): string {
  let base = header.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(base)) base = `col_${base}`.replace(/_+$/, "");
  base = base.slice(0, 28);
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  taken.add(key);
  return key;
}

/**
 * Header row → catalog; each data row → one option. The first column is the title.
 * The rest (≤ 12) become attributes. Each cell keeps its raw text as the span.
 */
export function tableToOptions(rows: string[][]): { catalog: Attribute[]; options: Option[] } {
  if (rows.length < 2) throw new TableError("a table needs a header row and at least one data row");
  const header = rows[0]!;
  const data = rows.slice(1);
  const taken = new Set<string>();
  const cols = header.slice(1, 1 + LIMITS.attributes).map((h, j) => {
    const type = inferType(data.map((r) => r[j + 1] ?? ""));
    const label = (h.trim() || `Column ${j + 2}`).slice(0, LIMITS.label);
    return { key: keyOf(label, taken), label, type, j: j + 1 };
  });
  const catalog: Attribute[] = cols.map(({ key, label, type }) => ({ key, label, type }));
  const options: Option[] = data.map((r) => {
    const cells: Record<string, Cell> = {};
    for (const c of cols) {
      const raw = r[c.j] ?? "";
      const value = toValue(c.type, raw);
      cells[c.key] = value === null ? { value: null, by: "table" } : { value, by: "table", span: raw.trim().slice(0, LIMITS.span) };
    }
    return {
      id: newId(),
      title: (r[0] ?? "").trim().slice(0, LIMITS.title) || "Untitled",
      cells,
      pros: [],
      cons: [],
      sourceText: r.join(", ").slice(0, LIMITS.sourceText),
    };
  });
  return { catalog, options };
}
