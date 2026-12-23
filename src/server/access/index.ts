// Capability tokens (ADR-0005): 128 random bits, 22 base64url characters. The store
// keeps only SHA-256 hashes. Tokens travel in the URL fragment and the Authorization
// header, never in a path or a query.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface Access {
  boardId: string;
  role: "owner" | "viewer";
}

export function mintToken(): string {
  return randomBytes(16).toString("base64url");
}

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

/** The token from `Authorization: Bearer <token>`, or null when absent or malformed. */
export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer (\S+)$/.exec(h);
  return m && TOKEN_RE.test(m[1]!) ? m[1]! : null;
}

// ---------------- Signed values (extraction tickets) ----------------

export function sign(secret: string, payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

/** The payload when the MAC is valid, else null. */
export function verify<T>(secret: string, signed: string): T | null {
  const [body, mac] = signed.split(".");
  if (!body || !mac) return null;
  const want = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function hmacHex(secret: string, s: string): string {
  return createHmac("sha256", secret).update(s).digest("hex");
}
