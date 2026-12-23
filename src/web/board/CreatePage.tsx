// Create a board: paste (or upload) → extract → save → open. The phase follows the
// board-lifecycle model: extracting → ready, or → needs_manual when the model fails
// or the demo cap is reached (offer your own key, retry ≤ 3 times, or save by hand).
import { useState } from "react";
import { LIMITS, newId, type Attribute, type BoardContent, type Option } from "../../core/board";
import { AiStepError, extractBoard, fallbackTitle, type AiSteps } from "../../core/ai";
import { isTable } from "../../core/table";
import { boardTransition, type BoardEvent } from "../../core/state";
import { KeyPanel } from "../byok";
import { savedBoards, forgetBoard, rememberBoard } from "./storage";
import type { Api } from "../api";

type Phase = "idle" | "extracting" | "needs_manual" | "saving";

export const MANUAL_CATALOG: Attribute[] = [
  { key: "price", label: "Price", type: "money", better: "lower" },
  { key: "address", label: "Address", type: "location" },
  { key: "notes", label: "Notes", type: "text" },
];

/** A table needs no model, so it works with the demo off and no key. */
const NO_AI: AiSteps = {
  catalog: async () => { throw new AiStepError("unavailable"); },
  option: async () => { throw new AiStepError("unavailable"); },
  filters: async () => { throw new AiStepError("unavailable"); },
};

/** No AI: one option per paragraph (or line), titled by its first line. */
export function manualOptions(text: string): Option[] {
  const blocks = text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const parts = blocks.length > 1 ? blocks : text.split("\n").map((b) => b.trim()).filter(Boolean);
  return parts.slice(0, LIMITS.options).map((b) => ({ id: newId(), title: fallbackTitle(b), cells: {}, pros: [], cons: [], sourceText: b.slice(0, LIMITS.sourceText) }));
}

export interface CreatePageProps {
  api: Api;
  demoAi: boolean;
  steps: (mode: "demo" | "byok") => AiSteps | null;
  onOpen: (ownerToken: string) => void;
}

export function CreatePage(p: CreatePageProps) {
  const [text, setText] = useState("");
  const [title, setTitle] = useState("My shortlist");
  const [phase, setPhase] = useState<Phase>("idle");
  const [hasKey, setHasKey] = useState(Boolean(p.steps("byok")));
  const [progress, setProgress] = useState<{ total: number; done: string[]; failed: number }>({ total: 0, done: [], failed: 0 });
  const [message, setMessage] = useState("");
  const [retries, setRetries] = useState(0);
  const [partial, setPartial] = useState<{ catalog: Attribute[]; options: Option[] } | null>(null);
  const [boards, setBoards] = useState(savedBoards());

  const go = (event: BoardEvent): void => {
    const s = boardTransition(phase === "idle" || phase === "saving" ? "extracting" : phase, event, { retries });
    if (s.state === "needs_manual") setPhase("needs_manual");
    if (s.actions.includes("offer_own_key_or_manual")) setMessage("The demo AI limit is reached. Use your own key, or save the options and fill them in by hand.");
  };

  async function save(content: BoardContent) {
    setPhase("saving");
    try {
      const r = await p.api.create(content);
      rememberBoard({ title: content.title, ownerToken: r.ownerToken, shareToken: r.shareToken, at: new Date().toISOString() });
      p.onOpen(r.ownerToken);
    } catch (e) {
      setPhase("needs_manual");
      setMessage(e instanceof Error ? e.message : "Saving failed.");
    }
  }

  async function extract() {
    const steps = p.steps(hasKey ? "byok" : "demo") ?? (isTable(text) ? NO_AI : null);
    if (!steps) {
      setPhase("needs_manual");
      setMessage("No AI is available. Add your own key, or save the options and fill them in by hand.");
      return;
    }
    setPhase("extracting");
    setMessage("");
    setProgress({ total: 0, done: [], failed: 0 });
    let catalog: Attribute[] = [];
    const options: Option[] = [];
    for await (const ev of extractBoard(text, steps, { concurrency: 5 })) {
      if (ev.type === "table") {
        catalog = ev.catalog;
        options.push(...ev.options);
      } else if (ev.type === "catalog") {
        catalog = ev.catalog;
        setProgress((x) => ({ ...x, total: ev.count }));
      } else if (ev.type === "option") {
        options.push(ev.option);
        setProgress((x) => ({ ...x, done: [...x.done, ev.option.title] }));
      } else if (ev.type === "option_failed") {
        options.push({ id: newId(), title: fallbackTitle(ev.segment), cells: {}, pros: [], cons: [], sourceText: ev.segment.slice(0, LIMITS.sourceText) });
        setProgress((x) => ({ ...x, failed: x.failed + 1 }));
      } else if (ev.type === "failed") {
        setPartial(catalog.length ? { catalog, options } : null);
        if (ev.code === "cap_reached") go("DEMO_CAP_REACHED");
        else {
          go("EXTRACT_FAILED");
          setMessage(`Extraction stopped: ${ev.error}`);
        }
        return;
      } else {
        go("EXTRACT_DONE");
        await save({ title: title.trim() || "My shortlist", catalog, options, filters: [] });
      }
    }
  }

  const retry = () => {
    const s = boardTransition("needs_manual", "EXTRACT_RETRY", { retries });
    if (s.state === "extracting") {
      setRetries(retries + 1);
      void extract();
    } else setMessage("Three tries failed. Save the options and fill them in by hand.");
  };

  const saveManual = () => {
    go("OPTIONS_ENTERED");
    const base = partial ?? { catalog: MANUAL_CATALOG, options: manualOptions(text) };
    void save({ title: title.trim() || "My shortlist", ...base, filters: [] });
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 200_000 || !/\.(csv|tsv|txt)$/i.test(f.name)) {
      setMessage("Use a .csv, .tsv or .txt file of 200 KB or less.");
      return;
    }
    setText((await f.text()).slice(0, LIMITS.pasteChars));
  };

  const busy = phase === "extracting" || phase === "saving";
  return (
    <main>
      <h1>Shortlist Board</h1>
      <p className="lead">Paste your shortlist — listing text, notes, messages or a table. The AI pulls out the details, you filter in plain words, compare side by side and on a map, and your group votes.</p>
      <section className="panel" aria-labelledby="paste-h">
        <h2 id="paste-h">1. Paste your options</h2>
        <label>
          Board name
          <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Options (up to 30)
          <textarea rows={10} value={text} maxLength={LIMITS.pasteChars} onChange={(e) => setText(e.target.value)} placeholder={"Casa Azul — $120 a night, 2 bedrooms, 5 Rua Nova, Lisboa. Pool.\n\nLoft Verde — $95 a night, 1 bedroom, near the beach."} />
        </label>
        <label>
          Or upload a CSV, TSV or text file
          <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" onChange={(e) => void onFile(e.target.files?.[0])} />
        </label>
        <p className="hint">Paste only content you may share with your group. The AI provider receives the text. Boards are deleted 30 days after the last edit.</p>
        <div className="row">
          <button type="button" disabled={busy || text.trim() === ""} onClick={() => void extract()}>
            {phase === "extracting" ? "Extracting…" : phase === "saving" ? "Saving…" : "2. Build my board"}
          </button>
          <span className="hint">{hasKey ? "Using your own key." : p.demoAi ? "Using the free demo AI." : "The demo AI is off."}</span>
        </div>
        <div aria-live="polite" className="progress">
          {phase === "extracting" && progress.total > 0 && <p>Found {progress.total} options. Extracted {progress.done.length}{progress.failed ? `, ${progress.failed} need manual entry` : ""}.</p>}
          {progress.done.length > 0 && <ul>{progress.done.map((t, i) => <li key={i}>{t}</li>)}</ul>}
        </div>
        {message && <p role="alert" className="error">{message}</p>}
        {phase === "needs_manual" && (
          <div className="row">
            <button type="button" onClick={retry}>Try again</button>
            <button type="button" className="secondary" onClick={saveManual}>Save and fill in by hand</button>
          </div>
        )}
      </section>
      <KeyPanel onChange={setHasKey} />
      {boards.length > 0 && (
        <section className="panel" aria-labelledby="mine-h">
          <h2 id="mine-h">Your boards in this browser</h2>
          <ul>
            {boards.map((b) => (
              <li key={b.ownerToken}>
                <a href={`/b#${b.ownerToken}`} onClick={(e) => { e.preventDefault(); p.onOpen(b.ownerToken); }}>{b.title}</a>{" "}
                <button type="button" className="link" onClick={() => { forgetBoard(b.ownerToken); setBoards(savedBoards()); }} aria-label={`Forget ${b.title}`}>forget</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
