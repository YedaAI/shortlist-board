import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `vite preview` serves the build with the same headers as production (vercel.json),
// so the end-to-end tests check the real CSP.
const vercel = JSON.parse(readFileSync(new URL("./vercel.json", import.meta.url), "utf8")) as {
  headers: { headers: { key: string; value: string }[] }[];
};
const prodHeaders = Object.fromEntries(vercel.headers[0]!.headers.map((h) => [h.key, h.value]));
// changeOrigin: false keeps the browser Host, so the API same-origin check (M2) passes.
const api = { "/api": { target: process.env.API_URL ?? "http://localhost:3000", changeOrigin: false } };

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 600 },
  server: { proxy: api },
  preview: { proxy: api, headers: prodHeaders },
});
