import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    // UI flows drive React + PGlite in one process; give them room on a busy machine.
    testTimeout: 60_000,
    // PGlite (WASM Postgres) starts in beforeAll; under parallel load that can pass 10 s.
    hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}", "api/**/*.ts"],
      exclude: ["**/*.d.ts", "src/web/main.tsx", "src/web/zod-jitless.ts"],
      thresholds: { lines: 98, branches: 98, functions: 98, statements: 98 },
    },
  },
});
