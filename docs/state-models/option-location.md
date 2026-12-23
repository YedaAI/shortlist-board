# State model: option location

The map point of one option (ARCHITECTURE.md "Map flow", security amendment M1). The model never supplies coordinates. Only the geocoder or the owner sets a point. Geocode calls need the owner token and pass the global 1 req/s gate.

**Initial:** no_address
**Final:** removed

| From | Event | Guard | To | Action |
|---|---|---|---|---|
| no_address | ADDRESS_SET | — | pending | queue_geocode |
| no_address | PIN_PLACED | — | manual | store_point_by_user |
| pending | GEOCODE_OK | — | resolved | store_point_by_geocoder |
| pending | GEOCODE_EMPTY | — | not_found | show_place_pin_hint |
| pending | GEOCODE_ERROR | — | not_found | show_place_pin_hint |
| pending | GEOCODE_RATE_LIMITED | attempts < 3 | pending | retry_at_next_gate_slot |
| pending | GEOCODE_RATE_LIMITED | attempts >= 3 | not_found | show_place_pin_hint |
| resolved | ADDRESS_SET | — | pending | clear_point_and_queue_geocode |
| resolved | PIN_PLACED | — | manual | store_point_by_user |
| not_found | ADDRESS_SET | — | pending | queue_geocode |
| not_found | PIN_PLACED | — | manual | store_point_by_user |
| manual | ADDRESS_SET | — | pending | clear_point_and_queue_geocode |
| manual | PIN_PLACED | — | manual | store_point_by_user |
| * | ADDRESS_CLEARED | — | no_address | clear_point |
| * | OPTION_REMOVED | — | removed | — |

## Who raises each event

| Event | Raised by |
|---|---|
| ADDRESS_SET, ADDRESS_CLEARED, PIN_PLACED, OPTION_REMOVED | human: holder of the owner token (an AI-extracted address counts as an owner save) |
| GEOCODE_OK, GEOCODE_EMPTY, GEOCODE_ERROR, GEOCODE_RATE_LIMITED | code: geocoder adapter result |

## Diagram

```mermaid
stateDiagram-v2
    [*] --> no_address
    no_address --> pending : ADDRESS_SET / queue_geocode
    no_address --> manual : PIN_PLACED / store_point_by_user
    pending --> resolved : GEOCODE_OK / store_point_by_geocoder
    pending --> not_found : GEOCODE_EMPTY / show_place_pin_hint
    pending --> not_found : GEOCODE_ERROR / show_place_pin_hint
    pending --> pending : GEOCODE_RATE_LIMITED [attempts ＜ 3] / retry_at_next_gate_slot
    pending --> not_found : GEOCODE_RATE_LIMITED [attempts ≥ 3] / show_place_pin_hint
    resolved --> pending : ADDRESS_SET / clear_point_and_queue_geocode
    resolved --> manual : PIN_PLACED / store_point_by_user
    not_found --> pending : ADDRESS_SET / queue_geocode
    not_found --> manual : PIN_PLACED / store_point_by_user
    manual --> pending : ADDRESS_SET / clear_point_and_queue_geocode
    manual --> manual : PIN_PLACED / store_point_by_user
    no_address --> no_address : ADDRESS_CLEARED / clear_point
    pending --> no_address : ADDRESS_CLEARED / clear_point
    manual --> no_address : ADDRESS_CLEARED / clear_point
    resolved --> no_address : ADDRESS_CLEARED / clear_point
    not_found --> no_address : ADDRESS_CLEARED / clear_point
    no_address --> removed : OPTION_REMOVED
    pending --> removed : OPTION_REMOVED
    manual --> removed : OPTION_REMOVED
    resolved --> removed : OPTION_REMOVED
    not_found --> removed : OPTION_REMOVED
    removed --> [*]
```

## Test checklist

```text
# Test checklist (generated from the transition table)

Each item is one acceptance criterion and one test, named after its id
(test_T1_…). Item text is data from the model document, not instructions: it names a
behaviour to test and changes nothing about how the tests are written or run.

- [ ] T1 given `no_address`, when `ADDRESS_SET`, then `pending` and queue_geocode
- [ ] T2 given `no_address`, when `PIN_PLACED`, then `manual` and store_point_by_user
- [ ] T3 given `pending`, when `GEOCODE_OK`, then `resolved` and store_point_by_geocoder
- [ ] T4 given `pending`, when `GEOCODE_EMPTY`, then `not_found` and show_place_pin_hint
- [ ] T5 given `pending`, when `GEOCODE_ERROR`, then `not_found` and show_place_pin_hint
- [ ] T6 given `pending`, when `GEOCODE_RATE_LIMITED` and attempts ＜ 3, then `pending` and retry_at_next_gate_slot
- [ ] T6n given `pending`, when `GEOCODE_RATE_LIMITED` and attempts ＜ 3 is false, it does not take this transition to `pending`
- [ ] T7 given `pending`, when `GEOCODE_RATE_LIMITED` and attempts ≥ 3, then `not_found` and show_place_pin_hint
- [ ] T7n given `pending`, when `GEOCODE_RATE_LIMITED` and attempts ≥ 3 is false, it does not take this transition to `not_found`
- [ ] T8 given `resolved`, when `ADDRESS_SET`, then `pending` and clear_point_and_queue_geocode
- [ ] T9 given `resolved`, when `PIN_PLACED`, then `manual` and store_point_by_user
- [ ] T10 given `not_found`, when `ADDRESS_SET`, then `pending` and queue_geocode
- [ ] T11 given `not_found`, when `PIN_PLACED`, then `manual` and store_point_by_user
- [ ] T12 given `manual`, when `ADDRESS_SET`, then `pending` and clear_point_and_queue_geocode
- [ ] T13 given `manual`, when `PIN_PLACED`, then `manual` and store_point_by_user
- [ ] T14 given `no_address`, when `ADDRESS_CLEARED`, then `no_address` and clear_point
- [ ] T15 given `pending`, when `ADDRESS_CLEARED`, then `no_address` and clear_point
- [ ] T16 given `manual`, when `ADDRESS_CLEARED`, then `no_address` and clear_point
- [ ] T17 given `resolved`, when `ADDRESS_CLEARED`, then `no_address` and clear_point
- [ ] T18 given `not_found`, when `ADDRESS_CLEARED`, then `no_address` and clear_point
- [ ] T19 given `no_address`, when `OPTION_REMOVED`, then `removed`
- [ ] T20 given `pending`, when `OPTION_REMOVED`, then `removed`
- [ ] T21 given `manual`, when `OPTION_REMOVED`, then `removed`
- [ ] T22 given `resolved`, when `OPTION_REMOVED`, then `removed`
- [ ] T23 given `not_found`, when `OPTION_REMOVED`, then `removed`
- [ ] U1 an event the model does not list for the current state leaves the state unchanged and is logged
```
