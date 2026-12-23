// Side by side: one column per option (2–5), one row per attribute; the best value
// per row is marked in text, not by colour alone (WCAG 2.2 AA).
import { cellOf, type BoardContent } from "../../core/board";
import { compare } from "../../core/filters";
import { formatValue } from "../format";

export function CompareView({ board, ids, onClose }: { board: Pick<BoardContent, "catalog" | "options">; ids: string[]; onClose: () => void }) {
  const opts = ids.map((id) => board.options.find((o) => o.id === id)).filter((o) => o !== undefined);
  const { rows } = compare(board, ids);
  return (
    <section aria-labelledby="compare-h" className="compare">
      <div className="row spread">
        <h2 id="compare-h">Compare {opts.length} options</h2>
        <button type="button" className="secondary" onClick={onClose}>Back to table</button>
      </div>
      <div className="scroll">
        <table>
          <caption className="sr-only">Side-by-side comparison. “Best” marks the best value in a row.</caption>
          <thead>
            <tr>
              <th scope="col">Attribute</th>
              {opts.map((o) => <th key={o.id} scope="col">{o.title}</th>)}
            </tr>
          </thead>
          <tbody>
            {board.catalog.map((a) => {
              const best = rows.find((r) => r.attr === a.key)!.best;
              return (
                <tr key={a.key}>
                  <th scope="row">{a.label}{a.better ? <span className="hint"> ({a.better} is better)</span> : null}</th>
                  {opts.map((o) => (
                    <td key={o.id} className={best.includes(o.id) ? "best" : undefined}>
                      {formatValue(cellOf(o, a.key)?.value ?? null)}
                      {best.includes(o.id) && <strong className="badge"> Best</strong>}
                    </td>
                  ))}
                </tr>
              );
            })}
            <tr>
              <th scope="row">Pros</th>
              {opts.map((o) => <td key={o.id}>{o.pros.join("; ") || "—"}</td>)}
            </tr>
            <tr>
              <th scope="row">Cons</th>
              {opts.map((o) => <td key={o.id}>{o.cons.join("; ") || "—"}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
