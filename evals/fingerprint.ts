// Eval freshness: a hash of everything that changes model behaviour — prompts,
// schemas, max tokens, the model pin and effort. The gate test fails when it differs
// from evals/results/latest.json, so a prompt or model change forces a paid eval run.
import { createHash } from "node:crypto";
import {
  CATALOG_SYSTEM, EFFORT, MAX_TOKENS, MODEL_PIN, catalogSchema, filtersSchema, filtersSystem, optionSchema, optionSystem,
} from "../src/core/ai";
import { ATTR_TYPES, type Attribute } from "../src/core/board";

export function fingerprint(): string {
  const sample: Attribute[] = ATTR_TYPES.map((t, i) => ({ key: `a${i}`, label: t, type: t }));
  const parts = {
    CATALOG_SYSTEM,
    option: optionSystem("TODAY"),
    filters: filtersSystem("TODAY"),
    catalogSchema: catalogSchema(),
    optionSchema: optionSchema(sample),
    filtersSchema: filtersSchema(sample),
    MAX_TOKENS,
    MODEL_PIN,
    EFFORT,
  };
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}
