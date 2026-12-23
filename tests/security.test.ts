// Static checks from the security review: no secret reaches the browser bundle or a
// VITE_ variable, only server/anthropic reads the demo key, and no raw HTML sink exists.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = new URL("..", import.meta.url).pathname;
function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((n) => {
    const p = join(dir, n);
    return statSync(join(ROOT, p)).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("secrets (M7, ADR-0007)", () => {
  it("browser and core code never read env or secrets", () => {
    for (const f of [...files("src/web"), ...files("src/core")]) {
      const s = read(f);
      expect(s, f).not.toMatch(/process\.env|import\.meta\.env\.VITE_|ANTHROPIC_API_KEY|DATABASE_URL|RATE_SECRET|CRON_SECRET/);
    }
  });

  it("only server/anthropic reads ANTHROPIC_API_KEY", () => {
    const readers = files("src").filter((f) => read(f).includes("ANTHROPIC_API_KEY"));
    expect(readers).toEqual(["src/server/anthropic/index.ts"]);
  });

  it(".env.example has no VITE_ secret", () => {
    expect(read(".env.example")).not.toMatch(/^VITE_/m);
  });

  it("no raw HTML sink in the source", () => {
    for (const f of files("src")) expect(read(f), f).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML/);
  });

  it("the BYOK key is never written to localStorage", () => {
    expect(read("src/web/byok/index.tsx")).not.toMatch(/window\.localStorage|localStorage\.(setItem|getItem)|localStorage\[/);
  });
});
