// One test per checklist item of docs/state-models/*.md (test_T1_… naming).
import { describe, expect, it } from "vitest";
import {
  boardTransition, DAY_MS, expiryAfter, locationTransition, spendTransition,
  type BoardEvent, type BoardState, type LocationEvent, type LocationState, type SpendEvent, type SpendState,
} from "../../src/core/state";

type Case<S, E, C> = [id: string, from: S, event: E, ctx: C, to: S, actions: string[]];

describe("board lifecycle", () => {
  const now = Date.UTC(2026, 10, 20);
  const recent = now - 10 * DAY_MS; // now + 30d ≤ edit + 90d
  const old = now - 70 * DAY_MS; // now + 30d > edit + 90d
  const cases: Case<BoardState, BoardEvent, object>[] = [
    ["T1", "extracting", "EXTRACT_DONE", {}, "ready", ["save_options"]],
    ["T2", "extracting", "EXTRACT_FAILED", {}, "needs_manual", ["show_manual_entry"]],
    ["T3", "extracting", "DEMO_CAP_REACHED", {}, "needs_manual", ["offer_own_key_or_manual"]],
    ["T4", "extracting", "EXPIRY_PASSED", {}, "expired", []],
    ["T5", "needs_manual", "OPTIONS_ENTERED", {}, "ready", ["save_options"]],
    ["T6", "needs_manual", "EXTRACT_RETRY", { retries: 2 }, "extracting", []],
    ["T7", "needs_manual", "EXTRACT_RETRY", { retries: 3 }, "needs_manual", ["show_manual_entry"]],
    ["T8", "needs_manual", "EXPIRY_PASSED", {}, "expired", []],
    ["T9", "ready", "OWNER_EDIT", {}, "ready", ["set_expiry_now_plus_30d"]],
    ["T10", "ready", "VOTE_CAST", { now, lastOwnerEdit: recent }, "ready", ["set_expiry_now_plus_30d"]],
    ["T11", "ready", "VOTE_CAST", { now, lastOwnerEdit: old }, "ready", ["set_expiry_last_owner_edit_plus_90d"]],
    ["T12", "ready", "ROTATE_SHARE", {}, "ready", ["replace_share_hash"]],
    ["T13", "ready", "ROTATE_OWNER", {}, "ready", ["replace_owner_hash"]],
    ["T14", "ready", "EXPIRY_PASSED", {}, "expired", []],
    ["T15", "expired", "REQUEST_RECEIVED", {}, "deleted", ["cascade_delete_return_404"]],
    ["T16", "expired", "PURGE_RUN", {}, "deleted", ["cascade_delete"]],
    ["T17", "extracting", "OWNER_DELETE", {}, "deleted", ["cascade_delete"]],
    ["T18", "ready", "OWNER_DELETE", {}, "deleted", ["cascade_delete"]],
    ["T19", "needs_manual", "OWNER_DELETE", {}, "deleted", ["cascade_delete"]],
    ["T20", "expired", "OWNER_DELETE", {}, "deleted", ["cascade_delete"]],
  ];
  it.each(cases)("test_%s", (id, from, event, ctx, to, actions) => {
    expect(boardTransition(from, event, ctx)).toEqual({ state: to, actions, row: id });
  });

  it("test_T6n / T7n: the guards split on retries < 3", () => {
    expect(boardTransition("needs_manual", "EXTRACT_RETRY", { retries: 3 }).state).not.toBe("extracting");
    expect(boardTransition("needs_manual", "EXTRACT_RETRY", {}).row).toBe("T6");
  });

  it("test_T10n / T11n: the vote guard picks exactly one row", () => {
    expect(boardTransition("ready", "VOTE_CAST", { now, lastOwnerEdit: old }).row).not.toBe("T10");
    expect(boardTransition("ready", "VOTE_CAST", { now, lastOwnerEdit: recent }).row).not.toBe("T11");
  });

  it("expiryAfter computes both actions", () => {
    expect(expiryAfter("set_expiry_now_plus_30d", now, old)).toBe(now + 30 * DAY_MS);
    expect(expiryAfter("set_expiry_last_owner_edit_plus_90d", now, old)).toBe(old + 90 * DAY_MS);
  });

  it("test_U1: an unlisted event leaves the state and is flagged", () => {
    expect(boardTransition("deleted", "OWNER_EDIT", {})).toEqual({ state: "deleted", actions: [], unhandled: true });
  });
});

describe("demo spend reservation", () => {
  const cases: Case<SpendState, SpendEvent, object>[] = [
    ["T1", "requested", "DEMO_DISABLED", {}, "refused", ["return_demo_unavailable"]],
    ["T2", "requested", "RESERVE_OK", {}, "reserved", ["reserve_worst_case_on_month_day_ipday"]],
    ["T3", "requested", "RESERVE_DENIED", {}, "refused", ["return_402_use_own_key"]],
    ["T4", "reserved", "CALL_SENT", {}, "calling", []],
    ["T5", "reserved", "SEND_FAILED", {}, "released", ["release_reservation"]],
    ["T6", "reserved", "CRON_STALE", {}, "settled", ["settle_worst_case"]],
    ["T7", "calling", "RESPONSE_OK", { actual: 1, reserved: 1 }, "settled", ["settle_actual_usage"]],
    ["T8", "calling", "RESPONSE_OK", { actual: 2, reserved: 1 }, "settled", ["settle_actual_usage_and_alert"]],
    ["T9", "calling", "RESPONSE_ERROR", { status: 429 }, "released", ["release_reservation"]],
    ["T10", "calling", "RESPONSE_ERROR", { status: 500 }, "settled", ["settle_worst_case"]],
    ["T11", "calling", "TIMEOUT", {}, "settled", ["settle_worst_case"]],
    ["T12", "calling", "ABORTED", {}, "settled", ["settle_worst_case"]],
    ["T13", "calling", "CRON_STALE", {}, "settled", ["settle_worst_case"]],
  ];
  it.each(cases)("test_%s", (id, from, event, ctx, to, actions) => {
    expect(spendTransition(from, event, ctx)).toEqual({ state: to, actions, row: id });
  });

  it("test_T7n/T8n and T9n/T10n: guards are exclusive", () => {
    expect(spendTransition("calling", "RESPONSE_OK", { actual: 2, reserved: 1 }).row).not.toBe("T7");
    expect(spendTransition("calling", "RESPONSE_OK", { actual: 1, reserved: 2 }).row).not.toBe("T8");
    for (const s of [400, 401, 429]) expect(spendTransition("calling", "RESPONSE_ERROR", { status: s }).row).toBe("T9");
    expect(spendTransition("calling", "RESPONSE_ERROR", { status: 400 }).row).not.toBe("T10");
    expect(spendTransition("calling", "RESPONSE_ERROR", { status: 503 }).row).not.toBe("T9");
  });

  it("test_U1", () => {
    expect(spendTransition("settled", "CALL_SENT", {}).unhandled).toBe(true);
  });
});

describe("option location", () => {
  const cases: Case<LocationState, LocationEvent, object>[] = [
    ["T1", "no_address", "ADDRESS_SET", {}, "pending", ["queue_geocode"]],
    ["T2", "no_address", "PIN_PLACED", {}, "manual", ["store_point_by_user"]],
    ["T3", "pending", "GEOCODE_OK", {}, "resolved", ["store_point_by_geocoder"]],
    ["T4", "pending", "GEOCODE_EMPTY", {}, "not_found", ["show_place_pin_hint"]],
    ["T5", "pending", "GEOCODE_ERROR", {}, "not_found", ["show_place_pin_hint"]],
    ["T6", "pending", "GEOCODE_RATE_LIMITED", { attempts: 2 }, "pending", ["retry_at_next_gate_slot"]],
    ["T7", "pending", "GEOCODE_RATE_LIMITED", { attempts: 3 }, "not_found", ["show_place_pin_hint"]],
    ["T8", "resolved", "ADDRESS_SET", {}, "pending", ["clear_point_and_queue_geocode"]],
    ["T9", "resolved", "PIN_PLACED", {}, "manual", ["store_point_by_user"]],
    ["T10", "not_found", "ADDRESS_SET", {}, "pending", ["queue_geocode"]],
    ["T11", "not_found", "PIN_PLACED", {}, "manual", ["store_point_by_user"]],
    ["T12", "manual", "ADDRESS_SET", {}, "pending", ["clear_point_and_queue_geocode"]],
    ["T13", "manual", "PIN_PLACED", {}, "manual", ["store_point_by_user"]],
    ["T14", "no_address", "ADDRESS_CLEARED", {}, "no_address", ["clear_point"]],
    ["T15", "pending", "ADDRESS_CLEARED", {}, "no_address", ["clear_point"]],
    ["T16", "manual", "ADDRESS_CLEARED", {}, "no_address", ["clear_point"]],
    ["T17", "resolved", "ADDRESS_CLEARED", {}, "no_address", ["clear_point"]],
    ["T18", "not_found", "ADDRESS_CLEARED", {}, "no_address", ["clear_point"]],
    ["T19", "no_address", "OPTION_REMOVED", {}, "removed", []],
    ["T20", "pending", "OPTION_REMOVED", {}, "removed", []],
    ["T21", "manual", "OPTION_REMOVED", {}, "removed", []],
    ["T22", "resolved", "OPTION_REMOVED", {}, "removed", []],
    ["T23", "not_found", "OPTION_REMOVED", {}, "removed", []],
  ];
  it.each(cases)("test_%s", (id, from, event, ctx, to, actions) => {
    expect(locationTransition(from, event, ctx)).toEqual({ state: to, actions, row: id });
  });

  it("test_T6n / T7n", () => {
    expect(locationTransition("pending", "GEOCODE_RATE_LIMITED", { attempts: 3 }).state).not.toBe("pending");
    expect(locationTransition("pending", "GEOCODE_RATE_LIMITED", {}).row).toBe("T6");
  });

  it("test_U1", () => {
    expect(locationTransition("removed", "ADDRESS_SET", {}).unhandled).toBe(true);
  });
});
