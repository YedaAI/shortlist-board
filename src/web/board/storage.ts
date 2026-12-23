// localStorage for the owner's edit links, the voter id and the display name.
// Never the BYOK key (that is sessionStorage, opt-in, in web/byok).

export interface SavedBoard {
  title: string;
  ownerToken: string;
  /** The group link token. Lower privilege than the owner token stored beside it. */
  shareToken?: string;
  at: string;
}

const BOARDS = "sb.boards";
const VOTER = "sb.voter";
const NAME = "sb.name";

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = store()?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    store()?.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the edit link on screen still works */
  }
}

export function savedBoards(): SavedBoard[] {
  const v = read<unknown>(BOARDS, []);
  return Array.isArray(v) ? (v as SavedBoard[]) : [];
}

export function rememberBoard(b: SavedBoard): void {
  write(BOARDS, [b, ...savedBoards().filter((x) => x.ownerToken !== b.ownerToken)].slice(0, 20));
}

export function forgetBoard(ownerToken: string): void {
  write(BOARDS, savedBoards().filter((x) => x.ownerToken !== ownerToken));
}

/** 128 random bits, 22 base64url characters — the same shape as a board token. */
export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function voterId(): string {
  const v = read<string>(VOTER, "");
  if (/^[A-Za-z0-9_-]{22}$/.test(v)) return v;
  const id = randomToken();
  write(VOTER, id);
  return id;
}

export function displayName(): string {
  return read<string>(NAME, "");
}

export function setDisplayName(name: string): void {
  write(NAME, name);
}
