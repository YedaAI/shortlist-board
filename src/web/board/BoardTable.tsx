// The board table: one row per visible option, one column per attribute. The owner
// edits a cell in place; a cell the provenance check nulled says so. Unknown values
// under an active filter are marked, never hidden silently.
import { useState, type FormEvent } from "react";
import { cellOf, type Attribute, type Option, type Value } from "../../core/board";
import { editText, formatValue, parseInput } from "../format";
import { VoteButtons } from "../share";
import type { Tally } from "../api";

function CellEditor({ attr, value, onSave, onCancel }: { attr: Attribute; value: Value | null; onSave: (v: Value | null) => void; onCancel: () => void }) {
  const [text, setText] = useState(editText(value));
  const [error, setError] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = parseInput(attr, text, value);
    if (v === undefined) setError(true);
    else onSave(v);
  };
  return (
    <form onSubmit={submit} className="cell-edit">
      <input aria-label={`New value for ${attr.label}`} value={text} onChange={(e) => setText(e.target.value)} autoFocus onKeyDown={(e) => e.key === "Escape" && onCancel()} />
      {error && <span role="alert" className="error">Not a valid {attr.type.replace("_", " ")}.</span>}
      <button type="submit">Save</button>
    </form>
  );
}

export interface BoardTableProps {
  catalog: Attribute[];
  options: Option[];
  unknown: Record<string, string[]>;
  owner: boolean;
  selected: string[];
  onToggle: (id: string) => void;
  focus: string | null;
  votes: Record<string, Tally>;
  mine: Record<string, 1 | -1>;
  canVote: boolean;
  onVote: (id: string, v: 1 | -1 | 0) => void;
  onSetCell: (id: string, attr: string, v: Value | null) => void;
  onRemove: (id: string) => void;
  onPlacePin: (id: string) => void;
}

export function BoardTable(p: BoardTableProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const hasLocation = p.catalog.some((a) => a.type === "location");
  return (
    <div className="scroll">
      <table className="board">
        <caption className="sr-only">Options. Select 2 to 5 to compare them side by side.</caption>
        <thead>
          <tr>
            <th scope="col">Compare</th>
            <th scope="col">Option</th>
            {p.catalog.map((a) => <th key={a.key} scope="col">{a.label}{a.unit ? <span className="hint"> ({a.unit})</span> : null}</th>)}
            <th scope="col">Votes</th>
            {p.owner && <th scope="col">Actions</th>}
          </tr>
        </thead>
        <tbody>
          {p.options.map((o) => (
            <tr key={o.id} className={o.id === p.focus ? "focus" : undefined}>
              <td>
                <input type="checkbox" aria-label={`Select ${o.title}`} checked={p.selected.includes(o.id)} onChange={() => p.onToggle(o.id)} />
              </td>
              <th scope="row">
                {o.title}
                {p.unknown[o.id] && <span className="unknown"> Unknown: {p.unknown[o.id]!.map((k) => p.catalog.find((a) => a.key === k)?.label ?? k).join(", ")}</span>}
              </th>
              {p.catalog.map((a) => {
                const cell = cellOf(o, a.key);
                const key = `${o.id}:${a.key}`;
                return (
                  <td key={a.key} title={cell?.span ? `Source: “${cell.span}”` : undefined}>
                    {editing === key ? (
                      <CellEditor attr={a} value={cell?.value ?? null} onCancel={() => setEditing(null)} onSave={(v) => { p.onSetCell(o.id, a.key, v); setEditing(null); }} />
                    ) : (
                      <>
                        {formatValue(cell?.value ?? null)}
                        {cell?.check && <span className="check"> (not found in the text — check it)</span>}
                        {cell?.value?.t === "location" && cell.value.point && <span className="hint"> 📍</span>}
                        {p.owner && <button type="button" className="link" aria-label={`Edit ${a.label} of ${o.title}`} onClick={() => setEditing(key)}>edit</button>}
                      </>
                    )}
                  </td>
                );
              })}
              <td>
                {p.canVote ? (
                  <VoteButtons title={o.title} up={p.votes[o.id]?.up ?? 0} down={p.votes[o.id]?.down ?? 0} mine={p.mine[o.id]} onVote={(v) => p.onVote(o.id, v)} />
                ) : (
                  <span>▲ {p.votes[o.id]?.up ?? 0} ▼ {p.votes[o.id]?.down ?? 0}</span>
                )}
              </td>
              {p.owner && (
                <td>
                  {hasLocation && <button type="button" className="link" onClick={() => p.onPlacePin(o.id)}>Place pin</button>}
                  <button type="button" className="link danger" aria-label={`Remove ${o.title}`} onClick={() => p.onRemove(o.id)}>Remove</button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
