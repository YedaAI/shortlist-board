// Share links and votes. Links carry the token in the URL fragment (/b#token), so
// it never reaches a server log or a Referer header (ADR-0005).
import { useState, type FormEvent } from "react";

export function boardUrl(origin: string, token: string): string {
  return `${origin}/b#${token}`;
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function LinkRow({ label, url, note }: { label: string; url: string; note: string }) {
  const [msg, setMsg] = useState("");
  return (
    <div className="link-row">
      <label>
        {label}
        <input readOnly value={url} onFocus={(e) => e.target.select()} />
      </label>
      <button type="button" onClick={async () => setMsg((await copy(url)) ? "Copied." : "Select the link and copy it.")}>Copy</button>
      <p className="hint">{note}</p>
      <p role="status">{msg}</p>
    </div>
  );
}

export interface SharePanelProps {
  origin: string;
  shareToken: string | null;
  ownerToken: string;
  onRotate: (which: "share" | "owner") => Promise<void>;
  onDelete: () => Promise<void>;
}

export function SharePanel(p: SharePanelProps) {
  const [confirm, setConfirm] = useState(false);
  return (
    <section className="panel" aria-labelledby="share-h">
      <h2 id="share-h">Share and vote</h2>
      {p.shareToken ? (
        <LinkRow label="Group link (view and vote)" url={boardUrl(p.origin, p.shareToken)} note="Anyone with this link can see the board and vote." />
      ) : (
        <p>The group link is not stored in this browser.</p>
      )}
      <LinkRow label="Your edit link (keep it private)" url={boardUrl(p.origin, p.ownerToken)} note="This link can change and delete the board." />
      <div className="row">
        <button type="button" className="secondary" onClick={() => p.onRotate("share")}>{p.shareToken ? "Make a new group link" : "Create a group link"}</button>
        <button type="button" className="secondary" onClick={() => p.onRotate("owner")}>Make a new edit link</button>
        {confirm ? (
          <>
            <button type="button" className="danger" onClick={() => p.onDelete()}>Yes, delete the board</button>
            <button type="button" className="secondary" onClick={() => setConfirm(false)}>Keep it</button>
          </>
        ) : (
          <button type="button" className="danger" onClick={() => setConfirm(true)}>Delete board</button>
        )}
      </div>
      <p className="hint">A new link stops the old one. Boards are deleted 30 days after the last edit.</p>
    </section>
  );
}

export function NamePrompt({ onSave }: { onSave: (name: string) => void }) {
  const [name, setName] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onSave(name.trim().slice(0, 40));
  };
  return (
    <form className="row" onSubmit={submit} aria-label="Your name">
      <label>
        Your name for votes
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="submit">Save name</button>
    </form>
  );
}

export function VoteButtons({ title, up, down, mine, onVote }: { title: string; up: number; down: number; mine: 1 | -1 | undefined; onVote: (v: 1 | -1 | 0) => void }) {
  return (
    <span className="votes">
      <button type="button" aria-pressed={mine === 1} aria-label={`Vote for ${title}`} onClick={() => onVote(mine === 1 ? 0 : 1)}>▲ {up}</button>
      <button type="button" aria-pressed={mine === -1} aria-label={`Vote against ${title}`} onClick={() => onVote(mine === -1 ? 0 : -1)}>▼ {down}</button>
    </span>
  );
}
