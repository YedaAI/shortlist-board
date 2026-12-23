// The privacy note and the demo terms (EXECUTION_PLAN L5). The privacy note states
// retention times and the outside services. These tests tie each claim to the code,
// so a change in the code fails here until the page says the same thing.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIMITS } from "../src/core/board";
import { MAX_LIFE_DAYS, RETENTION_DAYS } from "../src/core/state";
import { LEDGER_KEEP_DAYS, LEDGER_KEY_DAYS } from "../src/server/guard";
import { RATE_KEEP_DAYS } from "../src/server/store";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const vercel = JSON.parse(read("vercel.json")) as { buildCommand: string; headers: { headers: { key: string; value: string }[] }[] };

describe("privacy note matches the code", () => {
  const p = text(read("public/privacy.html"));

  it("board retention", () => {
    expect(p).toContain(`until ${RETENTION_DAYS} days after the owner's last edit`);
    expect(p).toContain(`extends this by ${RETENTION_DAYS} days`);
    expect(p).toContain(`more than ${MAX_LIFE_DAYS} days after the owner's last edit`);
  });

  it("stored text and name limits", () => {
    expect(p).toContain(`up to ${LIMITS.sourceText.toLocaleString("en-US")} characters`);
    expect(p).toContain(`1 to ${LIMITS.displayName} characters`);
  });

  it("the IP-based key and the cost records", () => {
    // One time on the page covers both the rate windows and the ledger's IP-day key.
    expect(RATE_KEEP_DAYS).toBe(LEDGER_KEY_DAYS);
    expect(p).toMatch(new RegExp(`\\(an HMAC\\)\\..*?How long: ${LEDGER_KEY_DAYS} days\\.`));
    expect(p).toContain(`How long: ${LEDGER_KEEP_DAYS} days`);
  });

  it("names every outside origin that the CSP allows, and the geocoder", () => {
    const NAMES: Record<string, string> = { "api.anthropic.com": "Anthropic", "tile.openstreetmap.org": "tile server" };
    const csp = vercel.headers[0]!.headers.find((h) => h.key === "Content-Security-Policy")!.value;
    const hosts = [...new Set([...csp.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map((m) => m[1]!))];
    expect(hosts.length).toBeGreaterThan(0);
    for (const h of hosts) {
      expect(NAMES[h], `CSP allows ${h}: name it in public/privacy.html and here`).toBeDefined();
      expect(p).toContain(NAMES[h]);
    }
    expect(p).toContain("Nominatim");
  });
});

describe("legal pages", () => {
  it.each(["public/privacy.html", "public/terms.html"])("%s works under the CSP: no script, no inline style", (f) => {
    const h = read(f);
    expect(h).not.toMatch(/<script|style=|<style/i);
    expect(h).toContain('<link rel="stylesheet" href="/legal.css" />');
  });

  it("the terms hold the paste-authority clause and link the privacy note", () => {
    const t = read("public/terms.html");
    expect(text(t)).toContain("Paste only content that you may share with your group and with the AI provider.");
    expect(t).toContain('href="/privacy.html"');
  });
});

describe("deploy check for owner placeholders", () => {
  const run = (dir: string) => spawnSync("sh", [join(ROOT, "scripts/check-legal.sh"), dir], { encoding: "utf8" });
  const dirWith = (html: string) => {
    const d = mkdtempSync(join(tmpdir(), "legal-"));
    writeFileSync(join(d, "page.html"), html);
    return d;
  };

  it("fails and names the file while an [OWNER: …] placeholder remains", () => {
    const r = run(dirWith("<p>[OWNER: contact email]</p>"));
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain("page.html");
  });

  it("passes when no placeholder remains", () => {
    expect(run(dirWith("<p>Contact: privacy@example.test</p>")).status).toBe(0);
  });

  it("runs before every Vercel build", () => {
    expect(vercel.buildCommand).toBe("sh scripts/check-legal.sh public && npm run build");
  });
});
