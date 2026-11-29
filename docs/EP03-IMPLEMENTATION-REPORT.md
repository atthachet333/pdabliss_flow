# EP03 implementation report — Smart Notification Engine, LINE Integration, Sally & Owner Control

_Condominium workstation DESKTOP-SBHSUSC, 2026-11-29. Baseline `c753a75` (EP02 closure);
implementation checkpoint `8e51304`; closure checkpoint recorded in this document's commit._

**Verdict: EP03 — LOCAL PASS / REAL LINE DELIVERY VERIFIED / REMAINING ACCEPTANCE PARTIAL —
CHECKPOINT.** Not production-ready; EP04 and EP05 require separate owner authorization.

## Closure (owner decision, 29 Nov 2026)

- One real Sally Flex reminder was delivered to the owner's iPhone (LINE HTTP 200, urgent
  template, avatar, working deep link), with no duplicate after a worker restart. LINE usage
  0 → 1 of 300, matching FLOW's ledger. Details: [final acceptance](EP03-FINAL-ACCEPTANCE.md).
- Not verified on real LINE (owner-reported or not exercised): cancellation (L08) and paid-bill
  (L09) suppression, acknowledged resume after emergency stop (L10), follow/unfollow events
  (L13), group delivery, and every multi-user case. The second LINE account is blocked by the
  LINE Login channel's _Developing_ status; real multi-user acceptance moves to the production
  pilot, while EP04 must still verify multi-user security independently.
- Findings recorded for EP04/EP05: workstation clock **+30.1 s** and not NTP-synchronized
  (reminders fired ~30 s early); Phase A cleanup timestamps stored +7 h (script fixed).
- Rich menu uploaded and verified, **not default**. Session shut down; LINE console
  restoration (LIFF endpoint, Use webhook OFF, Login channel Developing) owner-confirmed.
- Consolidated backlog: [EP04 handover](EP04-HANDOVER.md).

## Summary

FLOW now delivers reminders through a durable MariaDB queue and a real worker process. Every
send is re-validated at send time, quota-reserved under a row lock, transmitted once with a
stable LINE retry key, and recorded with a truthful outcome. The owner controls delivery from
`/admin/notifications` (pause, resume, emergency stop — persisted, audited, recent LINE login)
and sees real queue, delivery, quota, friend and worker data. Outbound sending defaults to
DISABLED; LIVE_TEST requires explicit approval, an allow-list, a cap and a time window;
PRODUCTION is refused until EP05.

## Phases

| Phase             | Result                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Cleanup         | Backup verified (SHA-256 `ac190d5f…5922`, outside Git, owner-only ACL); dry run; owner approved manifest `b99b3edfac39`; 103 appointments / 208 rules / 4 series cancelled, 1 invitation revoked, 1 workspace archived, 0 rows deleted; 0 eligible synthetic reminders remain. [Record](EP03-DATA-CLEANUP.md) |
| B Model           | Additive migration: 5 tables, 1 FK, seeded control row; drift clean on dev, test, shadow                                                                                                                                                                                                                      |
| C Worker          | `apps/worker` + `apps/api/src/notifications/*`: materialize, reconcile, claim, dispatch, retry, lease recovery, heartbeat, graceful shutdown, series extension                                                                                                                                                |
| D Sally Flex      | Six distinct reminder layouts + changed/cancelled; privacy-safe variants; gallery; form preview shows the real payload                                                                                                                                                                                        |
| E Friends         | Signed follow/unfollow registry with out-of-order protection; follower insight; four separate numbers; limitation stated                                                                                                                                                                                      |
| F Groups          | Join stays PENDING; owner link (existing) / reject / unlink; member-count billing; leave suppresses queue                                                                                                                                                                                                     |
| G Rich menu       | Spec validated against official limits; guarded CLI; candidate artwork rendered; **upload/activation pending owner approval**                                                                                                                                                                                 |
| H Admin           | Dashboard cards (delivery states, worker, followers, friends) all link to filtered detail pages; deliveries, plan, templates pages                                                                                                                                                                            |
| I Quota           | Ledger with reservations and commits, fail-closed decisions, 70/90/100 % warnings in the platform only                                                                                                                                                                                                        |
| J Verification    | See [quality gates](EP03-QUALITY-GATES.md)                                                                                                                                                                                                                                                                    |
| K Real LINE       | See [final acceptance](EP03-FINAL-ACCEPTANCE.md)                                                                                                                                                                                                                                                              |
| L Docs / handover | This set + [EP04 handover](EP04-HANDOVER.md)                                                                                                                                                                                                                                                                  |

## Key design decisions

1. **Delivery identity = (appointment, destination, fireAt)**, not the rule row (EP02 replaces
   rule rows on every edit). Prevents duplicates from unrelated edits; rescheduling supersedes.
2. **MariaDB-correct locking.** Candidates are read without locks, then each row is claimed in
   its own short transaction that starts with a primary-key `FOR UPDATE SKIP LOCKED`; the quota
   month row is always the first row locked in any settling transaction. Both rules come from
   real failures found on MariaDB 12.3 (`IN … ORDER BY … FOR UPDATE` locked every scanned row;
   snapshot isolation raised `ER_CHECKREAD` when a read view preceded the lock).
3. **No catch-up.** Anything more than 10 minutes late expires, including after pause, stop,
   outage or reactivation.
4. **Uncertainty is recorded, not guessed.** Timeouts and crashes after transmission are
   retried only with the same retry key and only while timely; otherwise `DELIVERY_UNCERTAIN`.
5. **Quarantine of EP02 data** by creation time in the control row, in addition to the
   cleanup.
6. **Worker in `apps/worker`, engine in the API package** (`@flow/api/worker-runtime`) so the
   worker shares the guarded store, policy and LINE clients instead of duplicating them.

## Security review (Section 33)

| Area                         | Finding / check                                                                                                                                            | Status |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Outbound                     | Push client constructed only in the worker runtime, only in LIVE_TEST; verifier gate V13 enforces it                                                       | OK     |
| Allow-list                   | LIVE_TEST targets FLOW destination UUIDs only (never raw LINE ids), cap and window enforced under the quota lock                                           | OK     |
| Webhook                      | signature before parse; claim + effect in one transaction (fixes an EP02 weakness where a failure after the claim lost the event); out-of-order protection | fixed  |
| Privacy                      | **Found:** redacted delivery/plan/activity rows exposed `bill-paid` / `bill-due` hints. **Fixed** (`safeReason`, `safeTemplate`) + regression test         | fixed  |
| Privacy (EP02, pre-existing) | Activity Center labelled a redacted `SUPPRESSED` rule "ชำระแล้ว" (revealing a paid bill). **Fixed** with a neutral label                                    | fixed  |
| Group content                | FULL content to a group only for WORKSPACE visibility, re-checked at send time                                                                             | OK     |
| Controls                     | owner-only, recent LINE login, optimistic version, audit with previous/new state and reason                                                                | OK     |
| Deep links                   | no tokens in links; access re-checked by the app; no GET/postback mutations                                                                                | OK     |
| Logs                         | worker JSON logs: counts and error class names only; no token, ids, titles                                                                                 | OK     |
| Credentials                  | DB backup option file and dump ACL owner-only; nothing secret in Git (V10 scans)                                                                           | OK     |
| DB guards                    | worker and cleanup refuse any database other than dev/test; production name refused                                                                        | OK     |
| Concurrency                  | claims and quota tested with two independent pools on real MariaDB; deadlock-prone lock order fixed                                                        | fixed  |
| Rich menu                    | write commands need `--execute` + exact confirmation; no deletion; tunnel hosts rejected                                                                   | OK     |

No critical or high-impact issue remains open in the implemented scope. The quota formula
is deliberately conservative (it may over-count after crashes), never under-counts.

## Changes to existing behaviour and tests

- EP02 tests that asserted "EP03 not enabled" (`delivery: 'not-enabled'`, `worker:
'not-enabled'`, `controls: 'not-enabled'`, read-only reader key list) were updated to assert
  the new truthful EP03 values (e.g. worker `not-running` without a heartbeat, unknown metrics
  still `null`). No assertion was weakened.
- The EP00 worker scaffold and its two tests (`describeWorker`, `exponentialBackoff`) were
  removed with the scaffold; their behaviour is replaced by `parseWorkerConfig` and
  `nextRetryAt` tests.
- Version strings: API and worker `0.3.0-ep03`.
