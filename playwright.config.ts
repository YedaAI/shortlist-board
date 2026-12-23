import { defineConfig, devices } from "@playwright/test";

// End to end at phone width (360 px) against the production build and its CSP.
// No AI key: the flows use a table paste and manual entry, so no paid call runs.
// E2E_BASE_URL=https://… runs the suite against a deployed site and starts no local
// server. The prose fallback only runs if that deployment has its demo AI off.
const live = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: 0,
  use: { ...devices["Desktop Chrome"], baseURL: live ?? "http://localhost:4317", viewport: { width: 360, height: 740 } },
  webServer: live ? undefined : [
    { command: "LOCAL_DB=memory PORT=3317 ANTHROPIC_API_KEY= npx tsx scripts/local-server.ts", url: "http://localhost:3317/api/config", reuseExistingServer: false, timeout: 60_000 },
    { command: "npx vite build && API_URL=http://localhost:3317 npx vite preview --port 4317 --strictPort", url: "http://localhost:4317", reuseExistingServer: false, timeout: 120_000 },
  ],
});
