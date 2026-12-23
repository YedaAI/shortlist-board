// Value ↔ text for display and for the cell editor. Pure; React escapes the output.
import type { Attribute, Filter, Value } from "../../core/board";
import { parseMoney } from "../../core/table";

const OP_TEXT: Record<Filter["op"], string> = { lt: "<", lte: "≤", gt: ">", gte: "≥", eq: "=", neq: "≠", between: "between", contains: "contains" };

export function formatValue(v: Value | null): string {
  if (v === null) return "—";
  switch (v.t) {
    case "number":
      return v.n.toLocaleString("en-US");
    case "money":
      return `${v.amount.toLocaleString("en-US")} ${v.currency}${v.per ? ` / ${v.per.replace("_", " ")}` : ""}`;
    case "text":
      return v.s;
    case "bool":
      return v.b ? "Yes" : "No";
    case "date":
      return v.iso;
    case "date_range":
      return `${v.from} → ${v.to}`;
    case "location":
      return v.address;
    case "list":
      return v.items.join(", ");
  }
}

/** Text for the editor input. */
export function editText(v: Value | null): string {
  if (v === null) return "";
  if (v.t === "money") return String(v.amount);
  if (v.t === "number") return String(v.n);
  if (v.t === "date_range") return `${v.from} ${v.to}`;
  return formatValue(v);
}

/**
 * Editor text → a Value for the attribute type. Empty text clears the cell.
 * Returns undefined when the text does not fit the type.
 */
export function parseInput(a: Attribute, text: string, prev: Value | null): Value | null | undefined {
  const s = text.trim();
  if (s === "") return null;
  switch (a.type) {
    case "number": {
      const n = Number(s.replace(/,/g, ""));
      return Number.isFinite(n) ? { t: "number", n } : undefined;
    }
    case "money": {
      const m = parseMoney(s);
      if (m) return { t: "money", ...m, ...(prev?.t === "money" && prev.per ? { per: prev.per } : {}) };
      const n = Number(s.replace(/,/g, ""));
      const currency = prev?.t === "money" ? prev.currency : "USD";
      return Number.isFinite(n) ? { t: "money", amount: n, currency, ...(prev?.t === "money" && prev.per ? { per: prev.per } : {}) } : undefined;
    }
    case "bool":
      return /^(y|yes|true|1)$/i.test(s) ? { t: "bool", b: true } : /^(n|no|false|0)$/i.test(s) ? { t: "bool", b: false } : undefined;
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? { t: "date", iso: s } : undefined;
    case "date_range": {
      const [from, to] = s.split(/\s+|→/).filter(Boolean);
      const ok = (d?: string) => d !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
      return ok(from) && ok(to) ? { t: "date_range", from: from!, to: to! } : undefined;
    }
    case "location":
      return { t: "location", address: s.slice(0, 200) };
    case "list":
      return { t: "list", items: s.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 10).map((x) => x.slice(0, 80)) };
    default:
      return { t: "text", s: s.slice(0, 200) };
  }
}

export function filterText(f: Filter, catalog: Attribute[]): string {
  const label = catalog.find((a) => a.key === f.attr)?.label ?? f.attr;
  const value = Array.isArray(f.value) ? `${f.value[0]}–${f.value[1]}` : typeof f.value === "boolean" ? (f.value ? "yes" : "no") : String(f.value);
  return `${label} ${OP_TEXT[f.op]} ${value}`;
}

/** Filter editor text → a filter value for the attribute type, or undefined. */
export function parseFilterValue(a: Attribute, op: Filter["op"], text: string): Filter["value"] | undefined {
  const s = text.trim();
  if (a.type === "number" || a.type === "money") {
    if (op === "between") {
      const parts = s.split(/[-–,\s]+/).filter(Boolean).map(Number);
      return parts.length === 2 && parts.every(Number.isFinite) ? [parts[0]!, parts[1]!] : undefined;
    }
    const n = Number(s.replace(/[$€£,]/g, ""));
    return s !== "" && Number.isFinite(n) ? n : undefined;
  }
  if (a.type === "bool") return /^(y|yes|true)$/i.test(s) ? true : /^(n|no|false)$/i.test(s) ? false : undefined;
  return s === "" ? undefined : s;
}

export const OPS_FOR: Record<Attribute["type"], Filter["op"][]> = {
  number: ["lt", "lte", "gt", "gte", "eq", "neq", "between"],
  money: ["lt", "lte", "gt", "gte", "eq", "neq", "between"],
  date: ["lt", "lte", "gt", "gte", "eq", "neq"],
  date_range: ["lt", "lte", "gt", "gte", "eq", "neq"],
  bool: ["eq", "neq"],
  text: ["contains", "eq", "neq"],
  location: ["contains", "eq", "neq"],
  list: ["contains", "eq", "neq"],
};

export { OP_TEXT };
