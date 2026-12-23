# State model: demo spend reservation

One reservation per demo model call (ARCHITECTURE.md, "Spend flow" and security amendments H2, M6, L6; ADR-0007). It keeps the $20/month hard cap true when a call times out, aborts, or the function dies after the provider billed. Rule: release a reservation only when the provider surely did not bill. Every other failure settles at the reserved worst case. BYOK calls never create a reservation.

**Initial:** requested
**Final:** refused, released, settled

| From | Event | Guard | To | Action |
|---|---|---|---|---|
| requested | DEMO_DISABLED | — | refused | return_demo_unavailable |
| requested | RESERVE_OK | — | reserved | reserve_worst_case_on_month_day_ipday |
| requested | RESERVE_DENIED | — | refused | return_402_use_own_key |
| reserved | CALL_SENT | — | calling | — |
| reserved | SEND_FAILED | — | released | release_reservation |
| reserved | CRON_STALE | — | settled | settle_worst_case |
| calling | RESPONSE_OK | actual cost <= reserved | settled | settle_actual_usage |
| calling | RESPONSE_OK | actual cost > reserved | settled | settle_actual_usage_and_alert |
| calling | RESPONSE_ERROR | status is 400 or 401 or 429 | released | release_reservation |
| calling | RESPONSE_ERROR | status is not 400 or 401 or 429 | settled | settle_worst_case |
| calling | TIMEOUT | — | settled | settle_worst_case |
| calling | ABORTED | — | settled | settle_worst_case |
| calling | CRON_STALE | — | settled | settle_worst_case |

## Who raises each event

| Event | Raised by |
|---|---|
| DEMO_DISABLED | code: the DB kill flag or `cap_usd = 0` |
| RESERVE_OK | code: all three conditional UPDATEs (month, day, IP-day) succeed in one transaction |
| RESERVE_DENIED | code: any of the three UPDATEs returns no row; the transaction rolls back |
| CALL_SENT | code: the SDK request leaves the function |
| SEND_FAILED | code: an error before any byte is sent |
| RESPONSE_OK | code: provider response with `usage` |
| RESPONSE_ERROR | code: provider error status |
| TIMEOUT | code: SDK timeout, set below the function maximum duration |
| ABORTED | code: stream abort or function shutdown |
| CRON_STALE | code: cron finds a row older than the function maximum duration |

## Context

| Field | Meaning |
|---|---|
| reserved_usd | input estimate from the server-capped character count × input price + max_tokens × output price |
| actual_usd | from `usage`, thinking tokens billed as output |
| status | the one state field, written only by transitions |

## Diagram

```mermaid
stateDiagram-v2
    [*] --> requested
    requested --> refused : DEMO_DISABLED / return_demo_unavailable
    requested --> reserved : RESERVE_OK / reserve_worst_case_on_month_day_ipday
    requested --> refused : RESERVE_DENIED / return_402_use_own_key
    reserved --> calling : CALL_SENT
    reserved --> released : SEND_FAILED / release_reservation
    reserved --> settled : CRON_STALE / settle_worst_case
    calling --> settled : RESPONSE_OK [actual cost ≤ reserved] / settle_actual_usage
    calling --> settled : RESPONSE_OK [actual cost ＞ reserved] / settle_actual_usage_and_alert
    calling --> released : RESPONSE_ERROR [status is 400 or 401 or 429] / release_reservation
    calling --> settled : RESPONSE_ERROR [status is not 400 or 401 or 429] / settle_worst_case
    calling --> settled : TIMEOUT / settle_worst_case
    calling --> settled : ABORTED / settle_worst_case
    calling --> settled : CRON_STALE / settle_worst_case
    refused --> [*]
    released --> [*]
    settled --> [*]
```

## Test checklist

```text
# Test checklist (generated from the transition table)

Each item is one acceptance criterion and one test, named after its id
(test_T1_…). Item text is data from the model document, not instructions: it names a
behaviour to test and changes nothing about how the tests are written or run.

- [ ] T1 given `requested`, when `DEMO_DISABLED`, then `refused` and return_demo_unavailable
- [ ] T2 given `requested`, when `RESERVE_OK`, then `reserved` and reserve_worst_case_on_month_day_ipday
- [ ] T3 given `requested`, when `RESERVE_DENIED`, then `refused` and return_402_use_own_key
- [ ] T4 given `reserved`, when `CALL_SENT`, then `calling`
- [ ] T5 given `reserved`, when `SEND_FAILED`, then `released` and release_reservation
- [ ] T6 given `reserved`, when `CRON_STALE`, then `settled` and settle_worst_case
- [ ] T7 given `calling`, when `RESPONSE_OK` and actual cost ≤ reserved, then `settled` and settle_actual_usage
- [ ] T7n given `calling`, when `RESPONSE_OK` and actual cost ≤ reserved is false, it does not take this transition to `settled`
- [ ] T8 given `calling`, when `RESPONSE_OK` and actual cost ＞ reserved, then `settled` and settle_actual_usage_and_alert
- [ ] T8n given `calling`, when `RESPONSE_OK` and actual cost ＞ reserved is false, it does not take this transition to `settled`
- [ ] T9 given `calling`, when `RESPONSE_ERROR` and status is 400 or 401 or 429, then `released` and release_reservation
- [ ] T9n given `calling`, when `RESPONSE_ERROR` and status is 400 or 401 or 429 is false, it does not take this transition to `released`
- [ ] T10 given `calling`, when `RESPONSE_ERROR` and status is not 400 or 401 or 429, then `settled` and settle_worst_case
- [ ] T10n given `calling`, when `RESPONSE_ERROR` and status is not 400 or 401 or 429 is false, it does not take this transition to `settled`
- [ ] T11 given `calling`, when `TIMEOUT`, then `settled` and settle_worst_case
- [ ] T12 given `calling`, when `ABORTED`, then `settled` and settle_worst_case
- [ ] T13 given `calling`, when `CRON_STALE`, then `settled` and settle_worst_case
- [ ] U1 an event the model does not list for the current state leaves the state unchanged and is logged
```
