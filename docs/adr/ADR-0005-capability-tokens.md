# ADR-0005: Capability tokens in the URL fragment, no accounts

- **Status:** Accepted 2026-11-16
- **Date:** 2026-11-16
- **Deciders:** Yeda AI

## Context
v1 has no accounts. A board is private by default and opens by a long random share link. Links will spread in group chats.

## Decision
We will mint two 128-bit tokens per board: an owner edit token and a share token for view and vote. We store only their SHA-256 hashes. Tokens travel in the URL fragment and the `Authorization` header. The reason is that this keeps tokens out of server logs and `Referer` headers.

## Alternatives considered
| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Token in the path | Simple links | Appears in access logs and referers | Leak surface |
| Magic-link email accounts | Recovery | Accounts are out of scope. Email is personal data | Out of v1 scope |

## Consequences
- **Positive:** no login, and the server stores no secret.
- **Negative / cost:** a lost owner link means lost edit rights. Votes can be stuffed by clearing storage (accepted for a demo).
- **Reversal cost / exit path:** high. Links in the wild must keep working, so a format change needs a migration path.
- **Follow-ups:** the "copy your private edit link" UX. Share-link rotation.

## Amendment — security review 2026-11-16

L5 applies: add owner-token rotation.
