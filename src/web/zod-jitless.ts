// Imported first by main.tsx. Zod 4 reads `jitless` when each object schema is built
// (at import time) and otherwise probes `new Function`, which our CSP (no
// 'unsafe-eval') reports as a violation. Found by the e2e CSP check.
import { z } from "zod";

z.config({ jitless: true });
