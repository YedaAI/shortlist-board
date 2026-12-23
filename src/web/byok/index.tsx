// Bring your own key (ADR-0007). The key lives in JS memory, with an opt-in to keep
// it in sessionStorage for this tab. Never localStorage. The browser calls the
// provider directly, so the key never reaches our server (CORS checked 2026-11-20).
// M4: only XSS controls and dependency review protect it; CSP does not.
import { useState } from "react";
import { EFFORT, httpLlmClient, localSteps, MODEL_PIN, type AiSteps, type FetchFn } from "../../core/ai";

const SESSION_KEY = "sb.byok";
let memoryKey = "";

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function getKey(): string {
  if (memoryKey) return memoryKey;
  return session()?.getItem(SESSION_KEY) ?? "";
}

export function setKey(key: string, remember: boolean): void {
  memoryKey = key.trim();
  const s = session();
  if (remember && memoryKey) s?.setItem(SESSION_KEY, memoryKey);
  else s?.removeItem(SESSION_KEY);
}

export function byokSteps(key: string, fetchFn: FetchFn, today = new Date().toISOString().slice(0, 10)): AiSteps {
  return localSteps({ llm: httpLlmClient({ apiKey: key, fetch: fetchFn, browser: true }), model: MODEL_PIN, effort: EFFORT, today });
}

export function KeyPanel({ onChange }: { onChange: (hasKey: boolean) => void }) {
  const [value, setValue] = useState(getKey());
  const [remember, setRemember] = useState(Boolean(session()?.getItem(SESSION_KEY)));
  const save = () => {
    setKey(value, remember);
    onChange(Boolean(getKey()));
  };
  const clear = () => {
    setValue("");
    setKey("", false);
    onChange(false);
  };
  return (
    <section className="panel" aria-labelledby="byok-h">
      <h3 id="byok-h">Use your own Anthropic key</h3>
      <p className="warn" role="note">
        Your key stays in this browser and goes only to api.anthropic.com. Any script that runs on this page could read it, so use a key with a low spend limit.
      </p>
      <label>
        API key
        <input type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder="sk-ant-api…" />
      </label>
      <label className="inline">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Keep it for this tab (sessionStorage)
      </label>
      <div className="row">
        <button type="button" onClick={save}>Use this key</button>
        <button type="button" className="secondary" onClick={clear}>Forget key</button>
      </div>
    </section>
  );
}
