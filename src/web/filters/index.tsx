// Filter bar: a plain-words request becomes editable chips; phrases the AI could not
// map show as "not applied" chips. Every chip can be edited or removed, and a filter
// can be added by hand. Evaluation runs in the browser (core/filters).
import { useState, type FormEvent } from "react";
import { newId, type Attribute, type Filter } from "../../core/board";
import type { FilterProposal } from "../../core/ai";
import { filterText, OPS_FOR, OP_TEXT, parseFilterValue } from "../format";

export interface FilterBarProps {
  catalog: Attribute[];
  filters: Filter[];
  onChange: (filters: Filter[]) => void;
  /** Null when no AI is available; the bar then offers manual filters only. */
  propose: ((request: string) => Promise<FilterProposal>) | null;
  hideUnknown: boolean;
  onHideUnknown: (v: boolean) => void;
}

function FilterForm({ catalog, initial, onSave, onCancel }: { catalog: Attribute[]; initial?: Filter; onSave: (f: Filter) => void; onCancel: () => void }) {
  const [attr, setAttr] = useState(initial?.attr ?? catalog[0]!.key);
  const a = catalog.find((x) => x.key === attr)!;
  const ops = OPS_FOR[a.type];
  const [op, setOp] = useState<Filter["op"]>(initial && ops.includes(initial.op) ? initial.op : ops[0]!);
  const [text, setText] = useState(initial ? (Array.isArray(initial.value) ? initial.value.join("-") : String(initial.value)) : "");
  const [error, setError] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = parseFilterValue(a, op, text);
    if (value === undefined) {
      setError(op === "between" ? "Enter two numbers, for example 100-200." : `Enter a value for ${a.label}.`);
      return;
    }
    onSave({ id: initial?.id ?? newId(), attr, op, value, by: "user" });
  };
  return (
    <form className="filter-form" onSubmit={submit} aria-label="Filter">
      <label>
        Attribute
        <select value={attr} onChange={(e) => { const next = catalog.find((x) => x.key === e.target.value)!; setAttr(next.key); setOp(OPS_FOR[next.type][0]!); }}>
          {catalog.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
      </label>
      <label>
        Condition
        <select value={op} onChange={(e) => setOp(e.target.value as Filter["op"])}>
          {ops.map((o) => <option key={o} value={o}>{OP_TEXT[o]}</option>)}
        </select>
      </label>
      <label>
        Value
        <input value={text} onChange={(e) => setText(e.target.value)} type={a.type === "date" || a.type === "date_range" ? "date" : "text"} />
      </label>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="row">
        <button type="submit">Apply</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export function FilterBar(p: FilterBarProps) {
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unmapped, setUnmapped] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | "new" | null>(null);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    if (!p.propose || request.trim() === "") return;
    setBusy(true);
    setError("");
    try {
      const r = await p.propose(request.trim());
      p.onChange([...p.filters, ...r.filters]);
      setUnmapped(r.unmapped);
      setRequest("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  };

  const save = (f: Filter) => {
    p.onChange(p.filters.some((x) => x.id === f.id) ? p.filters.map((x) => (x.id === f.id ? f : x)) : [...p.filters, f]);
    setEditing(null);
  };

  return (
    <section className="filters" aria-label="Filters">
      {p.propose && (
        <form className="request" onSubmit={ask}>
          <label htmlFor="request">Filter in plain words</label>
          <div className="row">
            <input id="request" value={request} maxLength={300} onChange={(e) => setRequest(e.target.value)} placeholder="under $200 a night, 2 bedrooms, pets allowed" />
            <button type="submit" disabled={busy}>{busy ? "Working…" : "Set filters"}</button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="error">{error}</p>}
      <ul className="chips" aria-label="Active filters">
        {p.filters.map((f) => (
          <li key={f.id} className={`chip ${f.by}`}>
            <button type="button" className="chip-text" onClick={() => setEditing(f.id)} aria-label={`Edit filter: ${filterText(f, p.catalog)}`}>
              {filterText(f, p.catalog)}
            </button>
            <button type="button" className="chip-x" onClick={() => p.onChange(p.filters.filter((x) => x.id !== f.id))} aria-label={`Remove filter: ${filterText(f, p.catalog)}`}>×</button>
          </li>
        ))}
        {unmapped.map((u, i) => (
          <li key={`u${i}`} className="chip unmapped">
            <span>Not applied: “{u}”</span>
            <button type="button" className="chip-x" onClick={() => setUnmapped(unmapped.filter((_, j) => j !== i))} aria-label={`Dismiss: ${u}`}>×</button>
          </li>
        ))}
      </ul>
      <div className="row">
        {p.catalog.length > 0 && <button type="button" className="secondary" onClick={() => setEditing("new")}>Add filter</button>}
        {p.filters.length > 0 && <button type="button" className="secondary" onClick={() => p.onChange([])}>Clear filters</button>}
        <label className="inline">
          <input type="checkbox" checked={p.hideUnknown} onChange={(e) => p.onHideUnknown(e.target.checked)} /> Hide options with unknown values
        </label>
      </div>
      {editing !== null && (
        <FilterForm
          key={editing}
          catalog={p.catalog}
          {...(editing !== "new" ? { initial: p.filters.find((f) => f.id === editing)! } : {})}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      )}
    </section>
  );
}
