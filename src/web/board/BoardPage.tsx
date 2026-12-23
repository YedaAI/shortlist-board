// One board: filters, table, compare, map, share and votes. The owner's changes save
// as Edit lists at the board version (409 → reload). Viewers filter locally only.
import { useCallback, useEffect, useMemo, useState } from "react";
import { applyEdit, cellOf, type Board, type Edit, type Filter, type Point, type Value } from "../../core/board";
import { evaluate } from "../../core/filters";
import { locationTransition, type LocationState } from "../../core/state";
import type { AiSteps } from "../../core/ai";
import { ApiError, type Api, type Config, type Loaded } from "../api";
import { FilterBar } from "../filters";
import { CompareView } from "../compare";
import { locatedOptions, MapView } from "../map";
import { NamePrompt, SharePanel } from "../share";
import { BoardTable } from "./BoardTable";
import { displayName, forgetBoard, rememberBoard, savedBoards, setDisplayName, voterId } from "./storage";

export interface BoardPageProps {
  api: Api;
  token: string;
  config: Config;
  /** AiSteps for filter requests (demo with this board's token, or BYOK); null = manual filters only. */
  steps: (token: string) => AiSteps | null;
  origin: string;
  onHome: () => void;
  onToken: (token: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

type View = "table" | "map" | "compare";

export function BoardPage(p: BoardPageProps) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [localFilters, setLocalFilters] = useState<Filter[] | null>(null);
  const [hideUnknown, setHideUnknown] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [view, setView] = useState<View>("table");
  const [focus, setFocus] = useState<string | null>(null);
  const [placing, setPlacing] = useState<string | null>(null);
  const [name, setName] = useState(displayName());
  const [busy, setBusy] = useState(false);
  const sleep = p.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const load = useCallback(async () => {
    try {
      setData(await p.api.load(p.token, voterId()));
      setError("");
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? "This board does not exist or has expired." : "The board could not load. Try again.");
    }
  }, [p.api, p.token]);

  useEffect(() => {
    void load();
  }, [load]);

  const board = data?.board;
  const owner = data?.role === "owner";
  const filters = localFilters ?? board?.filters ?? [];
  const result = useMemo(() => (board ? evaluate(board, filters, { hideUnknown }) : { visible: [], unknown: {} }), [board, filters, hideUnknown]);
  const located = useMemo(() => (board ? locatedOptions(board.options, board.catalog) : []), [board]);

  async function save(edits: Edit[], quiet = false): Promise<boolean> {
    if (!board || !data) return false;
    let next = board as Board;
    try {
      for (const e of edits) next = { ...next, ...applyEdit(next, e) };
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "That change is not valid.");
      return false;
    }
    setData({ ...data, board: next });
    try {
      const r = await p.api.edit(p.token, board.version, edits);
      setData((d) => (d ? { ...d, board: { ...d.board, version: r.version } } : d));
      if (!quiet) setStatus("Saved.");
      return true;
    } catch (e) {
      setStatus(e instanceof ApiError && e.status === 409 ? "Someone else changed the board. It is reloaded; make your change again." : "Saving failed; the board is reloaded.");
      await load();
      return false;
    }
  }

  const onFilters = (f: Filter[]) => {
    if (owner) {
      setLocalFilters(null);
      void save([{ kind: "set_filters", filters: f }], true);
    } else setLocalFilters(f);
  };

  const steps = p.steps(p.token);
  const propose = steps && board ? (r: string) => steps.filters(r, board.catalog) : null;

  async function vote(id: string, v: 1 | -1 | 0) {
    try {
      await p.api.vote(p.token, id, voterId(), name, v);
      await load();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "The vote failed.");
    }
  }

  async function locate() {
    if (!board) return;
    setBusy(true);
    const loc = board.catalog.filter((a) => a.type === "location");
    const edits: Edit[] = [];
    let missed = 0;
    for (const o of board.options) {
      for (const a of loc) {
        const v = cellOf(o, a.key)?.value;
        if (v?.t !== "location" || v.point) continue;
        let state: LocationState = locationTransition("no_address", "ADDRESS_SET", {}).state;
        for (let attempts = 1; state === "pending"; attempts++) {
          const r = await p.api.geocode(p.token, v.address).catch(() => ({ status: "error" as const }));
          if (r.status === "resolved") {
            state = locationTransition(state, "GEOCODE_OK", {}).state;
            edits.push({ kind: "set_cell", option: o.id, attr: a.key, value: { ...v, point: r.point } });
          } else if (r.status === "rate_limited") {
            state = locationTransition(state, "GEOCODE_RATE_LIMITED", { attempts }).state;
            if (state === "pending") await sleep(1100);
          } else state = locationTransition(state, r.status === "not_found" ? "GEOCODE_EMPTY" : "GEOCODE_ERROR", {}).state;
        }
        if (state === "not_found") missed++;
      }
    }
    if (edits.length) await save(edits, true);
    setBusy(false);
    setStatus(`Found ${edits.length} location${edits.length === 1 ? "" : "s"}.${missed ? ` ${missed} not found — use “Place pin”.` : ""}`);
  }

  const place = (id: string, point: Point) => {
    const o = board!.options.find((x) => x.id === id)!;
    const a = board!.catalog.find((x) => x.type === "location")!;
    const v = cellOf(o, a.key)?.value;
    const address = v?.t === "location" ? v.address : o.title;
    setPlacing(null);
    void save([{ kind: "set_cell", option: id, attr: a.key, value: { t: "location", address, point } }]);
  };

  async function rotate(which: "share" | "owner") {
    const r = await p.api.rotate(p.token, which);
    const saved = savedBoards().find((b) => b.ownerToken === p.token);
    if (which === "share") {
      rememberBoard({ title: board!.title, ownerToken: p.token, shareToken: r.token, at: saved?.at ?? new Date().toISOString() });
      setStatus("New group link made. The old one no longer works.");
      setData((d) => (d ? { ...d } : d));
    } else {
      forgetBoard(p.token);
      rememberBoard({ title: board!.title, ownerToken: r.token, ...(saved?.shareToken ? { shareToken: saved.shareToken } : {}), at: saved?.at ?? new Date().toISOString() });
      p.onToken(r.token);
    }
  }

  async function remove() {
    await p.api.remove(p.token);
    forgetBoard(p.token);
    p.onHome();
  }

  if (error) {
    return (
      <main>
        <p role="alert">{error}</p>
        <button type="button" onClick={p.onHome}>Make a new board</button>
      </main>
    );
  }
  if (!board || !data) return <main><p role="status">Loading the board…</p></main>;

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= 5 ? s : [...s, id]));
  const visible = result.visible.map((id) => board.options.find((o) => o.id === id)!);
  const shareToken = savedBoards().find((b) => b.ownerToken === p.token)?.shareToken ?? null;

  return (
    <main>
      <div className="row spread">
        <a href="/" onClick={(e) => { e.preventDefault(); p.onHome(); }}>← New board</a>
        <span className="badge">{owner ? "You can edit" : "View and vote"}</span>
      </div>
      {owner ? (
        <label className="title-edit">
          <span className="sr-only">Board name</span>
          <input
            className="h1"
            defaultValue={board.title}
            maxLength={120}
            onBlur={(e) => e.target.value.trim() && e.target.value !== board.title && void save([{ kind: "rename", title: e.target.value.trim() }])}
          />
        </label>
      ) : (
        <h1>{board.title}</h1>
      )}
      <p className="hint">{board.options.length} options · {result.visible.length} shown · deleted on {board.expiresAt.slice(0, 10)} unless edited</p>
      <p role="status" aria-live="polite">{status}</p>

      <FilterBar catalog={board.catalog} filters={filters} onChange={onFilters} propose={propose} hideUnknown={hideUnknown} onHideUnknown={setHideUnknown} />

      <nav className="row" aria-label="Views">
        <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>Table</button>
        <button type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>Map</button>
        <button type="button" aria-pressed={view === "compare"} disabled={selected.length < 2} onClick={() => setView("compare")}>
          Compare selected ({selected.length})
        </button>
        {owner && board.catalog.some((a) => a.type === "location") && (
          <button type="button" className="secondary" disabled={busy} onClick={() => void locate()}>{busy ? "Finding…" : "Find map locations"}</button>
        )}
      </nav>

      {!name && <NamePrompt onSave={(n) => { setDisplayName(n); setName(n); }} />}

      {view === "compare" && selected.length >= 2 ? (
        <CompareView board={board} ids={selected} onClose={() => setView("table")} />
      ) : view === "map" ? (
        <MapView
          located={located.filter((l) => result.visible.includes(l.id))}
          tileUrl={p.config.tileUrl}
          attribution={p.config.tileAttribution}
          attributionUrl={p.config.tileAttributionUrl}
          selected={focus}
          onSelect={(id) => { setFocus(id); setView("table"); }}
          placing={placing}
          onPlace={place}
        />
      ) : (
        <BoardTable
          catalog={board.catalog}
          options={visible}
          unknown={result.unknown}
          owner={owner}
          selected={selected}
          onToggle={toggle}
          focus={focus}
          votes={data.votes}
          mine={data.mine}
          canVote={Boolean(name)}
          onVote={(id, v) => void vote(id, v)}
          onSetCell={(id, attr, v: Value | null) => void save([{ kind: "set_cell", option: id, attr, value: v }])}
          onRemove={(id) => void save([{ kind: "remove_option", option: id }])}
          onPlacePin={(id) => { setPlacing(id); setView("map"); }}
        />
      )}

      {owner && <SharePanel origin={p.origin} shareToken={shareToken} ownerToken={p.token} onRotate={rotate} onDelete={remove} />}
    </main>
  );
}
