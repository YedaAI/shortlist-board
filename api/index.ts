// Vercel entry: every /api/* path is rewritten here (vercel.json) and routed in src/server/http.
import { vercelHandler } from "../src/server/http/index.js";

const handler = vercelHandler();
export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const DELETE = handler;
