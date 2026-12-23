// The three checked state models (docs/state-models/*.md) as transition tables.
// The store, the guard, the geocoder and the UI call transition() so that the code
// follows the model, and each checklist item (T1…, U1) is one test.

export interface Row<S extends string, E extends string, C> {
  id: string;
  from: S;
  event: E;
  guard?: (c: C) => boolean;
  to: S;
  actions: string[];
}

export interface Step<S> {
  state: S;
  actions: string[];
  /** U1: the model does not list this event for this state. The caller logs it. */
  unhandled?: true;
  row?: string;
}

export function machine<S extends string, E extends string, C>(rows: Row<S, E, C>[]) {
  return (state: S, event: E, ctx: C): Step<S> => {
    const r = rows.find((x) => x.from === state && x.event === event && (!x.guard || x.guard(ctx)));
    return r ? { state: r.to, actions: r.actions, row: r.id } : { state, actions: [], unhandled: true };
  };
}

// ---------------- Board lifecycle ----------------

export type BoardState = "extracting" | "needs_manual" | "ready" | "expired" | "deleted";
export type BoardEvent =
  | "EXTRACT_DONE" | "EXTRACT_FAILED" | "DEMO_CAP_REACHED" | "EXPIRY_PASSED" | "OPTIONS_ENTERED" | "EXTRACT_RETRY"
  | "OWNER_EDIT" | "VOTE_CAST" | "ROTATE_SHARE" | "ROTATE_OWNER" | "REQUEST_RECEIVED" | "PURGE_RUN" | "OWNER_DELETE";
export interface BoardCtx {
  retries?: number;
  now?: number;
  lastOwnerEdit?: number;
}

export const DAY_MS = 86_400_000;
export const RETENTION_DAYS = 30;
export const MAX_LIFE_DAYS = 90;

const retryOk = (c: BoardCtx) => (c.retries ?? 0) < 3;
const voteWithin = (c: BoardCtx) => c.now! + RETENTION_DAYS * DAY_MS <= c.lastOwnerEdit! + MAX_LIFE_DAYS * DAY_MS;

export const boardTransition = machine<BoardState, BoardEvent, BoardCtx>([
  { id: "T1", from: "extracting", event: "EXTRACT_DONE", to: "ready", actions: ["save_options"] },
  { id: "T2", from: "extracting", event: "EXTRACT_FAILED", to: "needs_manual", actions: ["show_manual_entry"] },
  { id: "T3", from: "extracting", event: "DEMO_CAP_REACHED", to: "needs_manual", actions: ["offer_own_key_or_manual"] },
  { id: "T4", from: "extracting", event: "EXPIRY_PASSED", to: "expired", actions: [] },
  { id: "T5", from: "needs_manual", event: "OPTIONS_ENTERED", to: "ready", actions: ["save_options"] },
  { id: "T6", from: "needs_manual", event: "EXTRACT_RETRY", guard: retryOk, to: "extracting", actions: [] },
  { id: "T7", from: "needs_manual", event: "EXTRACT_RETRY", guard: (c) => !retryOk(c), to: "needs_manual", actions: ["show_manual_entry"] },
  { id: "T8", from: "needs_manual", event: "EXPIRY_PASSED", to: "expired", actions: [] },
  { id: "T9", from: "ready", event: "OWNER_EDIT", to: "ready", actions: ["set_expiry_now_plus_30d"] },
  { id: "T10", from: "ready", event: "VOTE_CAST", guard: voteWithin, to: "ready", actions: ["set_expiry_now_plus_30d"] },
  { id: "T11", from: "ready", event: "VOTE_CAST", guard: (c) => !voteWithin(c), to: "ready", actions: ["set_expiry_last_owner_edit_plus_90d"] },
  { id: "T12", from: "ready", event: "ROTATE_SHARE", to: "ready", actions: ["replace_share_hash"] },
  { id: "T13", from: "ready", event: "ROTATE_OWNER", to: "ready", actions: ["replace_owner_hash"] },
  { id: "T14", from: "ready", event: "EXPIRY_PASSED", to: "expired", actions: [] },
  { id: "T15", from: "expired", event: "REQUEST_RECEIVED", to: "deleted", actions: ["cascade_delete_return_404"] },
  { id: "T16", from: "expired", event: "PURGE_RUN", to: "deleted", actions: ["cascade_delete"] },
  { id: "T17", from: "extracting", event: "OWNER_DELETE", to: "deleted", actions: ["cascade_delete"] },
  { id: "T18", from: "ready", event: "OWNER_DELETE", to: "deleted", actions: ["cascade_delete"] },
  { id: "T19", from: "needs_manual", event: "OWNER_DELETE", to: "deleted", actions: ["cascade_delete"] },
  { id: "T20", from: "expired", event: "OWNER_DELETE", to: "deleted", actions: ["cascade_delete"] },
]);

/** New expiry after an event, from the action the model names. */
export function expiryAfter(action: string, now: number, lastOwnerEdit: number): number {
  return action === "set_expiry_last_owner_edit_plus_90d" ? lastOwnerEdit + MAX_LIFE_DAYS * DAY_MS : now + RETENTION_DAYS * DAY_MS;
}

// ---------------- Demo spend reservation ----------------

export type SpendState = "requested" | "reserved" | "calling" | "settled" | "released" | "refused";
export type SpendEvent =
  | "DEMO_DISABLED" | "RESERVE_OK" | "RESERVE_DENIED" | "CALL_SENT" | "SEND_FAILED" | "CRON_STALE"
  | "RESPONSE_OK" | "RESPONSE_ERROR" | "TIMEOUT" | "ABORTED";
export interface SpendCtx {
  actual?: number;
  reserved?: number;
  status?: number;
}

const notBilled = (c: SpendCtx) => c.status === 400 || c.status === 401 || c.status === 429;

export const spendTransition = machine<SpendState, SpendEvent, SpendCtx>([
  { id: "T1", from: "requested", event: "DEMO_DISABLED", to: "refused", actions: ["return_demo_unavailable"] },
  { id: "T2", from: "requested", event: "RESERVE_OK", to: "reserved", actions: ["reserve_worst_case_on_month_day_ipday"] },
  { id: "T3", from: "requested", event: "RESERVE_DENIED", to: "refused", actions: ["return_402_use_own_key"] },
  { id: "T4", from: "reserved", event: "CALL_SENT", to: "calling", actions: [] },
  { id: "T5", from: "reserved", event: "SEND_FAILED", to: "released", actions: ["release_reservation"] },
  { id: "T6", from: "reserved", event: "CRON_STALE", to: "settled", actions: ["settle_worst_case"] },
  { id: "T7", from: "calling", event: "RESPONSE_OK", guard: (c) => c.actual! <= c.reserved!, to: "settled", actions: ["settle_actual_usage"] },
  { id: "T8", from: "calling", event: "RESPONSE_OK", guard: (c) => c.actual! > c.reserved!, to: "settled", actions: ["settle_actual_usage_and_alert"] },
  { id: "T9", from: "calling", event: "RESPONSE_ERROR", guard: notBilled, to: "released", actions: ["release_reservation"] },
  { id: "T10", from: "calling", event: "RESPONSE_ERROR", guard: (c) => !notBilled(c), to: "settled", actions: ["settle_worst_case"] },
  { id: "T11", from: "calling", event: "TIMEOUT", to: "settled", actions: ["settle_worst_case"] },
  { id: "T12", from: "calling", event: "ABORTED", to: "settled", actions: ["settle_worst_case"] },
  { id: "T13", from: "calling", event: "CRON_STALE", to: "settled", actions: ["settle_worst_case"] },
]);

// ---------------- Option location ----------------

export type LocationState = "no_address" | "pending" | "resolved" | "not_found" | "manual" | "removed";
export type LocationEvent =
  | "ADDRESS_SET" | "PIN_PLACED" | "GEOCODE_OK" | "GEOCODE_EMPTY" | "GEOCODE_ERROR" | "GEOCODE_RATE_LIMITED" | "ADDRESS_CLEARED" | "OPTION_REMOVED";
export interface LocationCtx {
  attempts?: number;
}

const attemptOk = (c: LocationCtx) => (c.attempts ?? 0) < 3;
const L = (id: string, from: LocationState, event: LocationEvent, to: LocationState, actions: string[], guard?: (c: LocationCtx) => boolean): Row<LocationState, LocationEvent, LocationCtx> =>
  guard ? { id, from, event, to, actions, guard } : { id, from, event, to, actions };

export const locationTransition = machine<LocationState, LocationEvent, LocationCtx>([
  L("T1", "no_address", "ADDRESS_SET", "pending", ["queue_geocode"]),
  L("T2", "no_address", "PIN_PLACED", "manual", ["store_point_by_user"]),
  L("T3", "pending", "GEOCODE_OK", "resolved", ["store_point_by_geocoder"]),
  L("T4", "pending", "GEOCODE_EMPTY", "not_found", ["show_place_pin_hint"]),
  L("T5", "pending", "GEOCODE_ERROR", "not_found", ["show_place_pin_hint"]),
  L("T6", "pending", "GEOCODE_RATE_LIMITED", "pending", ["retry_at_next_gate_slot"], attemptOk),
  L("T7", "pending", "GEOCODE_RATE_LIMITED", "not_found", ["show_place_pin_hint"], (c) => !attemptOk(c)),
  L("T8", "resolved", "ADDRESS_SET", "pending", ["clear_point_and_queue_geocode"]),
  L("T9", "resolved", "PIN_PLACED", "manual", ["store_point_by_user"]),
  L("T10", "not_found", "ADDRESS_SET", "pending", ["queue_geocode"]),
  L("T11", "not_found", "PIN_PLACED", "manual", ["store_point_by_user"]),
  L("T12", "manual", "ADDRESS_SET", "pending", ["clear_point_and_queue_geocode"]),
  L("T13", "manual", "PIN_PLACED", "manual", ["store_point_by_user"]),
  L("T14", "no_address", "ADDRESS_CLEARED", "no_address", ["clear_point"]),
  L("T15", "pending", "ADDRESS_CLEARED", "no_address", ["clear_point"]),
  L("T16", "manual", "ADDRESS_CLEARED", "no_address", ["clear_point"]),
  L("T17", "resolved", "ADDRESS_CLEARED", "no_address", ["clear_point"]),
  L("T18", "not_found", "ADDRESS_CLEARED", "no_address", ["clear_point"]),
  L("T19", "no_address", "OPTION_REMOVED", "removed", []),
  L("T20", "pending", "OPTION_REMOVED", "removed", []),
  L("T21", "manual", "OPTION_REMOVED", "removed", []),
  L("T22", "resolved", "OPTION_REMOVED", "removed", []),
  L("T23", "not_found", "OPTION_REMOVED", "removed", []),
]);
