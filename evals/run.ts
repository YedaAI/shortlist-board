// Paid eval runner (outside the gate): npm run eval -- --suite all --model claude-haiku-5-5 --trials 3 --budget-usd 0.5
// Uses the product's own steps (core/ai), so it measures the shipped prompts and checks.
// Exit: 0 both bars pass · 1 config/preflight/fatal · 2 a bar fails · 3 budget abort.
import { mkdirSync, writeFileSync } from "node:fs";
import {
  costUsd, EFFORT, escapeTag, httpLlmClient, LlmHttpError, MODEL_PIN, runCatalog, runFilters, runOption, StepOutputError, worstCaseUsd,
  type LlmClient, type StepConfig,
} from "../src/core/ai";
import { fingerprint } from "./fingerprint";
import { goldSegments, loadData, matchFilterSet, preflight, rawValue, scoreField, unmappedOk, type EvalData } from "./data";

export const TODAY = "2026-11-16"; // the labels' reference date for relative dates

export class BudgetAbort extends Error {}

/** Reserve the worst case before each call; stop before a call that could pass the limit. */
export function budgeted(llm: LlmClient, model: string, limitUsd: number) {
  const state = { spent: 0, reserved: 0, calls: 0 };
  const client: LlmClient = {
    async complete(r) {
      const est = worstCaseUsd(model, r.system.length + r.user.length + JSON.stringify(r.schema).length, r.maxTokens);
      if (state.spent + state.reserved + est > limitUsd) throw new BudgetAbort(`budget: next call needs $${est.toFixed(5)}, spent $${state.spent.toFixed(5)} of $${limitUsd}`);
      state.reserved += est;
      try {
        const out = await llm.complete(r);
        state.spent += costUsd(model, out.usage);
        return out;
      } catch (e) {
        state.spent += e instanceof StepOutputError ? costUsd(model, e.usage) : e instanceof LlmHttpError && [400, 401, 429].includes(e.status) ? 0 : est;
        throw e;
      } finally {
        state.reserved -= est;
        state.calls++;
      }
    },
  };
  return { client, state };
}

/** Answers from the labels: the offline check that plumbing and scorer give 100%. */
export function goldClient(d: EvalData): LlmClient {
  return {
    async complete(r) {
      const usage = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 };
      if (r.system.startsWith("You build")) {
        const c = d.cases.find((x) => r.user.includes(x.paste.slice(0, 200)))!;
        return { usage, json: { attributes: c.catalog.map((a) => ({ ...a, unit: a.unit ?? null, better: a.better ?? null })), anchors: c.options.map((o) => o.anchor) } };
      }
      if (r.system.startsWith("You extract")) {
        for (const c of d.cases) {
          const o = c.options.find((x) => r.user.includes(x.locator));
          if (!o) continue;
          const wire = (l: { v: unknown; span?: string | undefined }) =>
            l.v === null ? { found: false, value: "", span: "" } : { found: true, value: typeof l.v === "object" && l.v && "per" in l.v && l.v.per === null ? { ...l.v, per: "none" } : l.v, span: l.span ?? "" };
          return { usage, json: { title: wire(o.title), cells: Object.fromEntries(c.catalog.map((a) => [a.key, wire(o.fields[a.key]!)])), pros: [], cons: [] } };
        }
        throw new Error("gold: unknown segment");
      }
      const f = d.filterCases.find((x) => r.user.includes(`<request>\n${escapeTag(x.request, "request")}\n</request>`))!;
      const ops = (op: string | string[]) => (Array.isArray(op) ? op[0] : op.startsWith("@") ? d.equivalence[op]![0] : op);
      return { usage, json: { filters: f.expect.map((e) => ({ attr: e.attr, op: ops(e.op), value: e.value, phrase: f.request })), unmapped: f.unmapped } };
    },
  };
}

export interface Args {
  suite: "extraction" | "filters" | "all";
  model: string;
  trials: number;
  budgetUsd: number;
  fake: boolean;
  writeLatest: boolean;
  outDir: string;
}

export function parseArgs(argv: string[]): Args {
  const get = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    suite: (get("suite") ?? "all") as Args["suite"],
    model: get("model") ?? MODEL_PIN,
    trials: Number(get("trials") ?? "3"),
    budgetUsd: Number(get("budget-usd") ?? "1"),
    fake: argv.includes("--fake"),
    writeLatest: argv.includes("--write-latest"),
    outDir: get("out") ?? new URL("./results/", import.meta.url).pathname,
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export async function main(argv: string[], env: Record<string, string | undefined> = process.env, out: (s: string) => void = (s) => console.log(s)): Promise<number> {
  const a = parseArgs(argv);
  const d = loadData();
  const problems = preflight(d);
  if (problems.length) {
    out(`preflight failed:\n${problems.join("\n")}`);
    return 1;
  }
  const key = env.ANTHROPIC_API_KEY_EVAL ?? env.ANTHROPIC_API_KEY;
  if (!a.fake && !key) {
    out("error: set ANTHROPIC_API_KEY_EVAL (or ANTHROPIC_API_KEY), or pass --fake");
    return 1;
  }
  const base = a.fake ? goldClient(d) : httpLlmClient({ apiKey: key!, fetch: globalThis.fetch as never, timeoutMs: 90_000 });
  const { client, state } = budgeted(base, a.model, a.budgetUsd);
  const cfg: StepConfig = { llm: client, model: a.model, effort: EFFORT, today: TODAY };
  const ext: number[] = [];
  const fil: number[] = [];
  const walls: number[] = [];
  const misses: string[] = [];
  let code = 0;
  try {
    for (let t = 1; t <= a.trials; t++) {
      if (a.suite !== "filters") {
        let right = 0;
        let total = 0;
        for (const c of d.cases) {
          const segs = goldSegments(c);
          const t0 = performance.now();
          await runCatalog(cfg, c.paste).catch((e) => { if (e instanceof BudgetAbort || e instanceof LlmHttpError) throw e; });
          const outs = await Promise.all(segs.map((s) => runOption(cfg, s, c.catalog).catch((e) => { if (e instanceof BudgetAbort || e instanceof LlmHttpError) throw e; return null; })));
          if (c.options.length >= 10) walls.push(performance.now() - t0);
          c.options.forEach((o, i) => {
            const got = outs[i];
            for (const attr of c.catalog) {
              total++;
              const ok = got !== null && got !== undefined && scoreField(attr.type, o.fields[attr.key]!, rawValue(got.cells[attr.key]?.value ?? null));
              if (ok) right++;
              else misses.push(`t${t} ${c.id}#${i + 1}.${attr.key}`);
            }
            total++;
            if (got && scoreField("text", o.title, got.title)) right++;
            else misses.push(`t${t} ${c.id}#${i + 1}.title`);
          });
        }
        ext.push(right / total);
      }
      if (a.suite !== "extraction") {
        let right = 0;
        for (const f of d.filterCases) {
          const got = await runFilters(cfg, f.request, d.boards.get(f.board)!).catch((e) => { if (e instanceof BudgetAbort || e instanceof LlmHttpError) throw e; return null; });
          const ok = got !== null && matchFilterSet([f.expect, ...(f.alternatives ?? [])], d.equivalence, got.filters) && unmappedOk(f.unmapped, f.allowExtraUnmapped ?? false, got.unmapped);
          if (ok) right++;
          else misses.push(`t${t} ${f.id}`);
        }
        fil.push(right / d.filterCases.length);
      }
      out(`trial ${t}: extraction ${ext.length ? pct(ext.at(-1)!) : "-"} · filters ${fil.length ? pct(fil.at(-1)!) : "-"} · spent $${state.spent.toFixed(4)}`);
    }
  } catch (e) {
    out(`ABORTED: ${(e as Error).message}`);
    code = e instanceof BudgetAbort ? 3 : 1;
  }
  const bar = (xs: number[]) => xs.length === a.trials && mean(xs) >= 0.9 && Math.min(...xs) >= 0.85;
  const pass = (a.suite === "filters" || bar(ext)) && (a.suite === "extraction" || bar(fil));
  const sorted = [...walls].sort((x, y) => x - y);
  const report = {
    model: a.model, effort: EFFORT, fake: a.fake, date: new Date().toISOString(), suite: a.suite, trials: a.trials,
    extraction: ext.length ? { mean: mean(ext), min: Math.min(...ext), trials: ext } : null,
    filters: fil.length ? { mean: mean(fil), min: Math.min(...fil), trials: fil } : null,
    p95WallMs10: sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)] : null,
    costUsd: state.spent, calls: state.calls, pass, fingerprint: fingerprint(), misses: misses.slice(0, 200),
  };
  out(`extraction ${report.extraction ? pct(report.extraction.mean) : "-"} · filters ${report.filters ? pct(report.filters.mean) : "-"} · ${pass ? "PASS" : "FAIL"} · $${state.spent.toFixed(4)} in ${state.calls} calls`);
  mkdirSync(a.outDir, { recursive: true });
  const stamp = report.date.slice(0, 10);
  writeFileSync(`${a.outDir}/${stamp}-${a.model}${a.fake ? "-fake" : ""}.json`, `${JSON.stringify(report, null, 2)}\n`);
  if (a.writeLatest && pass && !a.fake && a.suite === "all" && a.model === MODEL_PIN) writeFileSync(`${a.outDir}/latest.json`, `${JSON.stringify(report, null, 2)}\n`);
  if (code) return code;
  return pass ? 0 : 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(await main(process.argv.slice(2)));
