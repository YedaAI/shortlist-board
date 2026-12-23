# State model: board lifecycle

One board from creation to deletion (ARCHITECTURE.md "Data model", ADR-0004, security amendments M1, M8). Retention: an owner edit sets expiry to now + 30 days. A vote also extends expiry by 30 days, but never past 90 days after the owner's last edit. `authorize()` treats an expired board as gone on every route.

**Initial:** extracting
**Final:** deleted

| From | Event | Guard | To | Action |
|---|---|---|---|---|
| extracting | EXTRACT_DONE | — | ready | save_options |
| extracting | EXTRACT_FAILED | — | needs_manual | show_manual_entry |
| extracting | DEMO_CAP_REACHED | — | needs_manual | offer_own_key_or_manual |
| extracting | EXPIRY_PASSED | — | expired | — |
| needs_manual | OPTIONS_ENTERED | — | ready | save_options |
| needs_manual | EXTRACT_RETRY | retries < 3 | extracting | — |
| needs_manual | EXTRACT_RETRY | retries >= 3 | needs_manual | show_manual_entry |
| needs_manual | EXPIRY_PASSED | — | expired | — |
| ready | OWNER_EDIT | — | ready | set_expiry_now_plus_30d |
| ready | VOTE_CAST | now + 30d <= last owner edit + 90d | ready | set_expiry_now_plus_30d |
| ready | VOTE_CAST | now + 30d > last owner edit + 90d | ready | set_expiry_last_owner_edit_plus_90d |
| ready | ROTATE_SHARE | — | ready | replace_share_hash |
| ready | ROTATE_OWNER | — | ready | replace_owner_hash |
| ready | EXPIRY_PASSED | — | expired | — |
| expired | REQUEST_RECEIVED | — | deleted | cascade_delete_return_404 |
| expired | PURGE_RUN | — | deleted | cascade_delete |
| * | OWNER_DELETE | — | deleted | cascade_delete |

## Who raises each event

| Event | Raised by |
|---|---|
| EXTRACT_DONE, EXTRACT_FAILED, DEMO_CAP_REACHED | code: extraction result or the spend reservation |
| OPTIONS_ENTERED, OWNER_EDIT, ROTATE_SHARE, ROTATE_OWNER, OWNER_DELETE, EXTRACT_RETRY | human: holder of the owner token |
| VOTE_CAST | human: holder of the share token |
| EXPIRY_PASSED | code: clock, checked in `authorize()` |
| REQUEST_RECEIVED | code: any read, edit or vote on an expired board |
| PURGE_RUN | code: daily cron with `CRON_SECRET` |

## Diagram

```mermaid
stateDiagram-v2
    [*] --> extracting
    extracting --> ready : EXTRACT_DONE / save_options
    extracting --> needs_manual : EXTRACT_FAILED / show_manual_entry
    extracting --> needs_manual : DEMO_CAP_REACHED / offer_own_key_or_manual
    extracting --> expired : EXPIRY_PASSED
    needs_manual --> ready : OPTIONS_ENTERED / save_options
    needs_manual --> extracting : EXTRACT_RETRY [retries ＜ 3]
    needs_manual --> needs_manual : EXTRACT_RETRY [retries ≥ 3] / show_manual_entry
    needs_manual --> expired : EXPIRY_PASSED
    ready --> ready : OWNER_EDIT / set_expiry_now_plus_30d
    ready --> ready : VOTE_CAST [now + 30d ≤ last owner edit + 90d] / set_expiry_now_plus_30d
    ready --> ready : VOTE_CAST [now + 30d ＞ last owner edit + 90d] / set_expiry_last_owner_edit_plus_90d
    ready --> ready : ROTATE_SHARE / replace_share_hash
    ready --> ready : ROTATE_OWNER / replace_owner_hash
    ready --> expired : EXPIRY_PASSED
    expired --> deleted : REQUEST_RECEIVED / cascade_delete_return_404
    expired --> deleted : PURGE_RUN / cascade_delete
    extracting --> deleted : OWNER_DELETE / cascade_delete
    ready --> deleted : OWNER_DELETE / cascade_delete
    needs_manual --> deleted : OWNER_DELETE / cascade_delete
    expired --> deleted : OWNER_DELETE / cascade_delete
    deleted --> [*]
```

## Test checklist

```text
# Test checklist (generated from the transition table)

Each item is one acceptance criterion and one test, named after its id
(test_T1_…). Item text is data from the model document, not instructions: it names a
behaviour to test and changes nothing about how the tests are written or run.

- [ ] T1 given `extracting`, when `EXTRACT_DONE`, then `ready` and save_options
- [ ] T2 given `extracting`, when `EXTRACT_FAILED`, then `needs_manual` and show_manual_entry
- [ ] T3 given `extracting`, when `DEMO_CAP_REACHED`, then `needs_manual` and offer_own_key_or_manual
- [ ] T4 given `extracting`, when `EXPIRY_PASSED`, then `expired`
- [ ] T5 given `needs_manual`, when `OPTIONS_ENTERED`, then `ready` and save_options
- [ ] T6 given `needs_manual`, when `EXTRACT_RETRY` and retries ＜ 3, then `extracting`
- [ ] T6n given `needs_manual`, when `EXTRACT_RETRY` and retries ＜ 3 is false, it does not take this transition to `extracting`
- [ ] T7 given `needs_manual`, when `EXTRACT_RETRY` and retries ≥ 3, then `needs_manual` and show_manual_entry
- [ ] T7n given `needs_manual`, when `EXTRACT_RETRY` and retries ≥ 3 is false, it does not take this transition to `needs_manual`
- [ ] T8 given `needs_manual`, when `EXPIRY_PASSED`, then `expired`
- [ ] T9 given `ready`, when `OWNER_EDIT`, then `ready` and set_expiry_now_plus_30d
- [ ] T10 given `ready`, when `VOTE_CAST` and now + 30d ≤ last owner edit + 90d, then `ready` and set_expiry_now_plus_30d
- [ ] T10n given `ready`, when `VOTE_CAST` and now + 30d ≤ last owner edit + 90d is false, it does not take this transition to `ready`
- [ ] T11 given `ready`, when `VOTE_CAST` and now + 30d ＞ last owner edit + 90d, then `ready` and set_expiry_last_owner_edit_plus_90d
- [ ] T11n given `ready`, when `VOTE_CAST` and now + 30d ＞ last owner edit + 90d is false, it does not take this transition to `ready`
- [ ] T12 given `ready`, when `ROTATE_SHARE`, then `ready` and replace_share_hash
- [ ] T13 given `ready`, when `ROTATE_OWNER`, then `ready` and replace_owner_hash
- [ ] T14 given `ready`, when `EXPIRY_PASSED`, then `expired`
- [ ] T15 given `expired`, when `REQUEST_RECEIVED`, then `deleted` and cascade_delete_return_404
- [ ] T16 given `expired`, when `PURGE_RUN`, then `deleted` and cascade_delete
- [ ] T17 given `extracting`, when `OWNER_DELETE`, then `deleted` and cascade_delete
- [ ] T18 given `ready`, when `OWNER_DELETE`, then `deleted` and cascade_delete
- [ ] T19 given `needs_manual`, when `OWNER_DELETE`, then `deleted` and cascade_delete
- [ ] T20 given `expired`, when `OWNER_DELETE`, then `deleted` and cascade_delete
- [ ] U1 an event the model does not list for the current state leaves the state unchanged and is logged
```
