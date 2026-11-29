# EP03 requirements traceability

Status: **AUTO** = automated test evidence; **DB** = real MariaDB test evidence; **BROWSER** =
Playwright Chrome/WebKit (not real device); **REAL** = owner-observed on LINE; **OPEN** = not
verified. Test files: `packages/shared/tests/ep03-notifications.test.ts`,
`apps/api/tests/support/ep03.ts` (MemoryStore + MariaDB), `apps/api/tests/line-outbound.test.ts`,
`apps/api/tests/rich-menu.test.ts`, `apps/worker/tests/worker.test.ts`,
`.qa/ep03-browser/visual-qa.ts`.

| Section | Requirement                                                                                          | Implementation                                                       | Evidence                               |
| ------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------- |
| 02      | Native execution check                                                                               | host, PS 5.1, Node 24.15, npm 11.12, MariaDB 12.3.2, Git, temp files | session log                            |
| 04      | EP02 baseline 309 + 49, 31 gates + 1 skip                                                            | `ep02-verify.ps1` before changes                                     | PASS (`.qa/ep02/summary.txt`)          |
| 06 A    | Backup, inventory, dry run, approval, cleanup                                                        | `scripts/ep03-cleanup.mjs`, [cleanup record](EP03-DATA-CLEANUP.md)   | executed + verified (V13)              |
| 08      | Additive notification model, exact uniques                                                           | migration `20261129090000_ep03_notifications`                        | drift PASS (V04), DB                   |
| 09      | Bangkok semantics, fixed vs relative, all-day, leap/month-end, duplicates                            | EP02 calc + delivery identity                                        | AUTO, DB                               |
| 10      | Reconciliation (update, reschedule, cancel, paid/unpaid, revoke, unlink, leave, unfollow, recurring) | sync hooks + worker reconcile + send-time                            | AUTO, DB                               |
| 11      | Worker: polling, batches, leases, recovery, shutdown, backoff+jitter, heartbeat, no busy loop        | `notifications/engine.ts`, `apps/worker`                             | AUTO, DB, V12                          |
| 11      | Concurrent claiming, independent connections                                                         | PK lock + SKIP LOCKED per row                                        | DB (two pools)                         |
| 11      | Stable retry key, 409 duplicate, uncertain                                                           | `line/outbound.ts`, `record()`                                       | AUTO, DB                               |
| 12      | Fresh send-time eligibility, 10-minute stale rule, no catch-up                                       | `notifications/evaluate.ts`                                          | AUTO, DB                               |
| 13      | Push to user and authorized group only; no broadcast                                                 | `line/outbound.ts`; allow-list in LIVE_TEST                          | AUTO; REAL (see acceptance)            |
| 14      | DISABLED / DRY_RUN / LIVE_TEST / PRODUCTION (refused)                                                | `apps/worker/src/config.ts`                                          | AUTO, V12                              |
| 15–16   | Six distinct Sally templates, Thai tone, privacy-safe, altText, limits                               | `shared/src/sally-flex.ts`                                           | AUTO, BROWSER gallery                  |
| 17      | Secure deep links, no token, no GET mutation                                                         | LIFF links; paid only in authenticated detail                        | AUTO; REAL pending                     |
| 18      | Friend tracking, four separate numbers, masked ids, limitation stated                                | `domain/line-events.ts`, `/admin/friends`                            | AUTO, DB                               |
| 19      | Group pending → link / reject / unlink, no auto test message                                         | destinations service                                                 | AUTO, DB                               |
| 20      | Webhook signature, dedupe, transactional, out-of-order                                               | `line/webhook.ts` + `LineEventService`                               | AUTO, DB                               |
| 21      | Six-area rich menu, LIFF routes, limits, safe workflow                                               | `line/rich-menu.ts`, `cli/rich-menu.ts`                              | AUTO, V14; artwork OPEN                |
| 22–23   | Admin areas connected, clickable cards, truthful states                                              | `domain/operations.ts`, admin pages                                  | AUTO, BROWSER                          |
| 24      | Activity Center redaction (incl. bill hints)                                                         | server projection, `safeReason`                                      | AUTO, DB                               |
| 25      | Offboarding suppression, no blind restore                                                            | `identity.setUserStatus` + reconcile                                 | AUTO, DB; REAL = B3 (EP04)             |
| 26      | Quota read, ledger, reservations, thresholds, fail closed, no upgrade                                | engine + `/admin/quota`                                              | AUTO, DB                               |
| 27      | Pause / resume / emergency stop, audited, recent auth                                                | `domain/notifications.ts`                                            | AUTO, DB, BROWSER                      |
| 28      | Health: worker heartbeat, queue, quota freshness, webhook                                            | `/admin/health`                                                      | AUTO, BROWSER                          |
| 29      | User-facing delivery status, honest wording                                                          | appointment detail, Today, preview                                   | BROWSER                                |
| 30–32   | Tests, MariaDB, browser 7 widths × 2 engines                                                         | see quality gates                                                    | [quality gates](EP03-QUALITY-GATES.md) |
| 33      | Security review                                                                                      | [implementation report](EP03-IMPLEMENTATION-REPORT.md) §Security     | done                                   |
| 35–37   | Guarded real LINE acceptance and shutdown                                                            | [final acceptance](EP03-FINAL-ACCEPTANCE.md)                         | see register                           |
