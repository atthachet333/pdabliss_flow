# EP05 — Codex Targeted Independent Re-audit

**Re-audit time:** 2026-12-04 12:01 +07:00  
**Auditor:** Codex, independent targeted release/security/reliability review  
**Repository:** `D:\S2A_PROJECT\pdabliss_flow`  
**Remediation commit:** `a59e555c747c40162cc448c0cf30f2d6bf7431c0`  
**Candidate reviewed:** `20261204-111547-flow-a59e555`  
**Production observed:** `20261203-223608-flow-a8bc4eb` / `a8bc4eba19e6f15a48593c9d22675ac6a14e00a4`

## 1. Independent conclusion

The three original P1 safety defects no longer reproduce. The monthly budget is enforced against
the locked quota-month ledger; an uncertain outcome stops the undispatched remainder of its batch
and durable failure history crosses ticks, processes and workers; and PRODUCTION is default-deny to
an owner-managed cohort with a final locked authorization check immediately before transport.

No unresolved P0 or P1 was found. Two new P2 defects were independently reproduced:

1. An automatic EMERGENCY_STOP update and its audit insert are not one transaction. An injected
   audit-write failure leaves delivery safely stopped but can omit the required audit record.
2. The optional, separately approved and currently disabled monitor LINE-alert path counts alerted
   incidents instead of recipient messages for its five-message rolling limit, and marks an
   incident alerted even when every provider push was rejected.

The autonomous monitor itself is implemented and tested, but it is not active in production until
the owner registers its Scheduled Task. Local `ALERTS.log`, Windows Application events and the
Admin Center are adequate for a controlled 3–5-person beta only with automatic containment, task
registration and a named daily human review. The optional LINE alert channel must remain disabled
until the two alert-delivery defects are fixed and independently tested.

## 2. Finding-by-finding closure assessment

| Original finding                                                    | Status                              | Independent assessment                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AUD-001 — P1 monthly budget reset by approval label**             | **CLOSED — independently verified** | The original unsafe label-change assertion fails. Its safe inverse passes in memory and MariaDB. Eight targeted cases cover renewal, restart, budget change, mode change, rejected versus uncertain outcomes, Bangkok month rollover and two real database connections. The reservation transaction uses `committedTotal + reserved + newCost` under the quota-month row lock; the label is metadata only.                                                          |
| **AUD-002 — P1 delayed containment and tick-local failure history** | **PARTIALLY RESOLVED**              | The beta-blocking behavior is closed: first uncertainty leaves provider calls at one, unstarted claims retain their keys, other workers see the persistent stop, and three failures in 60 minutes since the last resume trip before a fourth call. Already handed-off requests are recorded honestly and cannot be recalled. New finding REAUD-001 means the stop and its audit are not atomic during an audit persistence failure; containment still fails closed. |
| **AUD-003 — P1 no durable beta participant binding**                | **CLOSED — independently verified** | Empty cohort is default-deny; ordinary access approval does not add a participant; owner-only, recent-authenticated changes are serialized; max five is enforced; removal/suspension/disabled destination take effect; a final member/user/destination check runs under lock; groups are refused; a new label starts empty. The MariaDB removal race made no provider call.                                                                                         |
| **AUD-004 — P2 monitoring required human/agent polling**            | **PARTIALLY RESOLVED**              | A standalone five-minute SYSTEM Scheduled Task, local reporter, database incidents, Admin Center status and critical containment are implemented and tested without an agent or worker. Recovery never resumes delivery. Production task state is still `not registered`, so monitoring is not active. The optional LINE channel also has REAUD-002 and must remain disabled.                                                                                       |

## 3. Scope and safety boundaries

This was the requested targeted re-audit, not a repeat of EP04 or the complete EP05 audit. I read
the original audit, remediation record, re-audit handover, progress journal, beta plan and
operations runbook; reviewed the changed engine, cohort, store, monitor, CLI, task and migration
paths; reused still-valid original evidence; and added only focused failure-injection fixtures.

Mutation tests used the in-memory store or the guarded `pdabliss_flow_test` MariaDB database. No
production migration, cohort/user change, task registration, PM2 mutation, service restart, LINE
push, group send, Cloudflare change or deployment occurred. The original report is unchanged:

- SHA-256: `8551f5b92ddac8dacf7bf99514003bfd4f5b352c0b36ba24d47217d3c76d1dfd`
- `git diff -- docs/EP05-CODEX-INDEPENDENT-AUDIT.md`: empty

## 4. Original reproductions and targeted regression results

### 4.1 Original adversarial evidence

| Execution                                                              | Result                    | Meaning                                                                                                                                                                                             |
| ---------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Original `.qa/ep05-audit/uncertain-batch.test.ts` against remediation  | **0/3 pass**, as expected | The three assertions deliberately describe the old unsafe behavior. They no longer hold. The first two also encounter the new default-deny cohort, so this file alone does not isolate AUD-001/002. |
| Safe inverse `.qa/ep05-audit/remediated.test.ts`                       | **4/4 pass**              | Isolates first-uncertain containment, 2+1 durable failures, label-independent budget and non-cohort refusal.                                                                                        |
| Targeted memory suites: `ep05-remediation.test.ts` + `monitor.test.ts` | **46/46 pass**            | 35 AUD-001/002/003 cases, 10 monitor cases and one owner-only monitor API case.                                                                                                                     |
| Local monitor reporter                                                 | **4/4 pass**              | Healthy run, new alerts, database outage start/hourly dedupe/recovery, and crashed/garbled child output.                                                                                            |

The original P1 results are therefore reversed without weakening the original fixture. The safe
fixture explicitly enrols only recipients needed to isolate budget/containment behavior.

### 4.2 Real MariaDB and concurrency evidence

`npm run test:db` completed **140/140 pass** against the guarded test database at five migrations.
Relevant results include:

- AUD-001: **8/8**, including simultaneous claims through two independent Prisma pools.
- AUD-002: **13/13**, including cross-worker fencing, in-flight stop/expiry, crash recovery,
  stable retry keys, lost outcomes, resume and the 60-minute durable failure policy.
- AUD-003: **14/14**, including concurrent removal after claim/reservation on a second connection.
- Monitor core: **10/10**, including incident dedupe, quota discrepancy containment and recovery
  that closes an incident without resuming delivery.
- The broader database run retained process-interruption, authorization, transaction rollback,
  quota, idempotency and isolation coverage.

The test database reports **five migrations** and “Database schema is up to date.” A separate
full shadow-drift command could not run because the external secret file has no development/shadow
URL in this audit context; it exited before a database connection. This is not treated as blocking
because the complete migration set is deployed in the guarded test schema, all 140 integration
tests passed, the DDL was independently inspected, and candidate migration bytes match the
manifest.

### 4.3 Changed-component quality and secret checks

- Workspace TypeScript checks: **PASS** for shared, design-system, API, worker and web.
- ESLint on the changed engine/cohort/monitor/store/route/CLI and new regression suites: **PASS**.
- `npm run check:secrets`: **PASS**, 412 files scanned.
- Candidate artifact tree and migration recomputation: **PASS**; see section 8.

## 5. AUD-001 — monthly budget assessment

The effective PRODUCTION budget check is at
`apps/api/src/notifications/engine.ts:841-852`. Inside the reservation transaction, the engine
locks the Bangkok quota-month ledger and refuses when:

`committedTotal + reserved + reservationCost > monthlyBudget`.

This makes the counter independent of approval label, renewal, process lifetime and sending mode.
The same ledger receives LIVE_TEST canary commitments, accepted PRODUCTION sends, conservative
uncertain outcomes and approved monitor-alert reservations. Definitive provider rejection releases
the reservation; a retry for a possibly sent request does not add a second cost.

The interaction tests verified:

- a lower replacement budget adds no capacity; an explicit increase only increases the ceiling;
- hourly/daily checks and the monthly check run in the locked reservation path;
- provider consumption uses a non-regressing high-water value and the LINE reserve is checked
  independently of the FLOW monthly ceiling;
- concurrent workers cannot reserve past the shared month row;
- a Bangkok month rollover uses a new row and does not carry old reservations;
- label and mode changes do not create a new monthly FLOW allowance.

No budget bypass or accidental delivery double-charge was reproduced. REAUD-002 can conservatively
over-count rejected optional monitor alerts, but it does not widen sending capacity.

## 6. AUD-002 — containment and recovery assessment

The PRODUCTION tick checks durable breakers before dispatch and after each outcome. A local
`halted` fence stops the current loop immediately; remaining undispatched claims are released with
their existing retry keys. Every send transaction re-reads the persistent control, so a different
worker's already-held claim cannot silently pass a committed EMERGENCY_STOP.

The distinction at the transport boundary is preserved:

- **Not handed to LINE:** no provider call; claim is released/suppressed/expired with evidence and
  may be reconsidered only under the normal authorization/retry rules.
- **Already handed to LINE:** cannot be recalled. Accepted/rejected/possibly-sent outcomes are
  recorded truthfully. A possibly-sent retry keeps the same deterministic LINE retry key; an
  unresolved outcome becomes `DELIVERY_UNCERTAIN` and is never blindly replayed.

The durable breaker counts attempted LIVE_TEST/PRODUCTION rows from the database. For failures it
uses the later of the last authorized control change and the 60-minute window; label changes,
restarts, separate ticks and other workers do not reset it. A reviewed owner resume changes the
control boundary and starts a new count; pre-resume uncertain rows are not replayed.

Core safety is independently closed. Audit completeness is only partial because of REAUD-001.

## 7. AUD-003 — beta participant authorization assessment

The additive cohort table starts empty and the engine fails closed. A participant must be ACTIVE,
LINE-verified, attached to their own ACTIVE private destination, normally authorized for the
appointment, and an active member of the exact approval label. Group destinations are rejected.

Owner changes require owner policy plus the existing recent LINE authentication middleware. The
service serializes changes on the control row, locks the target user/member, enforces five members,
and writes the cohort change and its audit inside one transaction. The unique `(cohort, userId)`
constraint prevents duplicate expansion. Directly corrupting a label above five trips containment.

Immediately before transport, the send transaction locks and rechecks control, user, cohort row,
destination, appointment/policy and ledger context. In the removal race, the undispatched reminder
is `SUPPRESSED` as `not-in-beta-cohort` and its reservation is released; it is not incorrectly
classified `DELIVERY_UNCERTAIN` because no provider call occurred.

A replacement approval label deliberately begins with no members. This is operationally less
convenient but safely binds participant approval to the new authorization and was accepted as a
fail-closed design.

## 8. Migration and candidate assessment

### 8.1 Migration

`20261204090000_ep05_beta_safety` is additive:

- creates `notification_cohort_members`, `monitor_checks` and `monitor_incidents`;
- adds `notification_deliveries(status, updatedAt)`;
- adds the cohort `userId → users.id` foreign key with RESTRICT/CASCADE;
- creates uniqueness/indexes for cohort membership and incident lookup;
- inserts no rows and changes no control, participant or sending state.

An empty cohort is therefore default-deny. Existing data and all four earlier migration files are
preserved. MariaDB DDL can commit statement by statement rather than as one all-or-nothing
transaction, so a deployment interruption must be handled by the guarded Prisma migration status
workflow; production procedure already keeps the worker DISABLED/EMERGENCY_STOP and creates a
verified pre-migration backup. The old `a8bc4eb` application ignores the added tables/index and is
compatible with the upgraded schema. Database rollback is consequently an application rollback,
not a destructive down migration. A backup made after upgrade includes the new tables; the old app
can ignore them, while restore into the isolated restore schema remains the required recovery path.

### 8.2 Candidate identity

| Item               | Independent result                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Git remote         | `https://github.com/atthachet333/pdabliss_flow`                                               |
| Checkout           | `main`; HEAD and `origin/main` both `b2ef8793716fc88e9680c2c0ddb7f92ef5cb48f0`                |
| Remediation commit | `a59e555c747c40162cc448c0cf30f2d6bf7431c0`, parent `d54ff6c...`                               |
| Candidate manifest | Release ID `20261204-111547-flow-a59e555`; commit and subject match `a59e555`                 |
| Web artifact       | 86 files, SHA-256 `3e83cad7159cb036d8656b41a45597aac110fa85f5c2605550cb52c4547b95ed` — match  |
| API artifact       | 264 files, SHA-256 `4ff6858d2ed6638ee9ce39ecc9e69062e4ff14c0c0c8e3b1dff1e57eb1e6c716` — match |
| Worker artifact    | 9 files, SHA-256 `f406d9a145f05bcfb7b68b5548510859f6d83075e1af6b91cd1f266318b7e7d3` — match   |
| Shared artifact    | 60 files, SHA-256 `b43051aa04bb7bd33c688e96d099ec56cabe53ac077d17b5db391950b2bce546` — match  |
| New migration      | SHA-256 `7fa9cb0b2c3540c43374586e75ac944a17250269747edda5c8f460f8d9f1f59c` — match            |

The candidate exists only as the staged immutable release and is not the production release.

## 9. AUD-004 — autonomous monitoring assessment

### 9.1 Implemented and verified

- `PDA BLISS FLOW Monitor` is defined as a Windows Scheduled Task running as SYSTEM every five
  minutes, with a four-minute execution limit and `MultipleInstances IgnoreNew`; overlapping runs
  are therefore skipped rather than concurrent.
- Its protected runner resolves `CURRENT_RELEASE.txt` each run and starts that release's bounded
  `flow-monitor.ps1` without an interactive session, Codex or Claude Code.
- The monitor checks PM2 worker state/restarts, heartbeat freshness, expected versus observed mode,
  authorization expiry, clock, uncertainty/failures, unexpected sending, backlog, LINE/FLOW quota,
  budget, backup freshness/result, disk and the previous monitor run.
- WARNING/CRITICAL incidents are durable and deduplicated. CRITICAL conditions call persistent
  EMERGENCY_STOP; recovery resolves the incident but never resumes delivery.
- `shared\monitor\ALERTS.log` and optional Windows Application events are produced by the local
  reporter even when the database/CLI child is unavailable. The Admin Center endpoint is owner-only
  and treats a never-run or stale monitor as UNKNOWN rather than healthy.
- Unknown host facts do not cause containment. Positive unsafe evidence does.
- PM2 is queried only through the existing guarded FLOW helper; no daemon-wide mutation occurs.

### 9.2 Implemented versus active

The task definition and failure fixtures pass, but the production task is **not registered**.
`flow-monitor-task.ps1 -Show` independently returned `PDA BLISS FLOW Monitor : not registered`.
Consequently there is currently no autonomous production monitor run, incident heartbeat,
`ALERTS.log` update or Windows event from this implementation.

For this controlled beta, local-only alerting is acceptable only if the task is registered before
the first resume, automatic critical containment remains enabled, and one named owner/operator
reviews the Admin Center plus local alert/event state at least daily. It is not sufficient as the
long-term unattended or off-host alert design. A host/database outage can leave only local evidence,
and total host/storage loss can remove that evidence with the local backups.

The optional LINE alert uses an independent approval value, runs in the monitor rather than the
worker, restricts recipients to ACTIVE owners' ACTIVE private chats, uses deterministic retry keys,
reserves quota under the month-ledger lock and honors the provider reserve. It does not recursively
enter the notification queue. It nevertheless must stay disabled because of REAUD-002.

## 10. New findings

### REAUD-001 — P2 — EMERGENCY_STOP and its audit are not atomic

- **References:** `apps/api/src/notifications/engine.ts:241-267`.
- **Scenario:** inject a failure in `appendAudit` after `updateControl` succeeds.
- **Independent result:** `.qa/ep05-reaudit/emergency-stop-audit-atomicity.test.ts` failed its safe
  assertion: control was `EMERGENCY_STOP`, not rolled-back `RUNNING`, and there was no audit row.
- **Impact:** containment remains durable and fail-closed, so this is not a sending bypass. The
  incident record can be incomplete after a narrow database/audit failure, and the next trip sees
  “already stopped” and does not backfill the audit.
- **Required fix:** place the compare-and-set transition and audit insert in one store transaction,
  or durably reconcile/backfill an unaudited automatic stop. Add MemoryStore and MariaDB failure
  injection.
- **Beta blocking:** **No** for the controlled beta, with explicit acceptance and stop-state review;
  fix before broader production/compliance reliance.

### REAUD-002 — P2 — Optional owner LINE-alert cap and delivery state are incorrect

- **References:** `apps/api/src/ops/alerts.ts:54-58`, `apps/api/src/ops/alerts.ts:80-114`.
- **Scenario A:** two ACTIVE owners, two alerts on the first run and one on the second.
- **Independent result A:** six fake provider messages were accepted against the documented maximum
  five. The rolling counter counts incident rows while each incident can send to several owners;
  repeated runs can exceed the message cap further.
- **Scenario B:** one owner and a definitive provider rejection.
- **Independent result B:** `sent=0`, but the incident was assigned `alertedAt`, preventing the
  monitor's normal new-incident path from retrying the alert.
- **Impact:** only the separately approved external alert channel is affected. Quota reservations
  are conservative, so this cannot widen notification sending or breach the provider reserve, but
  it can exceed the owner-approved alert rate and lose an external alert.
- **Required fix:** count actual recipient-message attempts/acceptances in a durable rolling window;
  reserve/settle per recipient; mark an incident alerted only under an explicitly defined success
  policy; retain deterministic retry keys for safe retry.
- **Beta blocking:** **No**, provided `FLOW_MONITOR_ALERTS` and task `-OwnerAlerts` remain disabled.

## 11. Current production safety state

Read-only verification at approximately 11:57–12:01 +07:00 found:

| Control                  | Independent result                                                                                                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release                  | `CURRENT_RELEASE.txt` remains `20261203-223608-flow-a8bc4eb`                                                                                                                                                    |
| Delivery control         | `EMERGENCY_STOP`, version 4                                                                                                                                                                                     |
| Worker                   | Latest privileged doctor evidence (11:19) reports online from `a8bc4eb`, mode `DISABLED`, restarts 0, not persisted. This audit shell was correctly refused access to the SYSTEM PM2 pipe and made no PM2 call. |
| Production authorization | `internal-beta-1` session cost 0; no activation was performed                                                                                                                                                   |
| Deliveries               | One historical `ACCEPTED`; zero uncertain; zero in flight                                                                                                                                                       |
| Quota                    | FLOW committed 1, reserved 0; LINE used 1/300; discrepancy 0                                                                                                                                                    |
| Database                 | Production remains at the four migrations used by `a8bc4eb`; the new migration was not applied                                                                                                                  |
| Monitor                  | `PDA BLISS FLOW Monitor : not registered`                                                                                                                                                                       |
| Rich Menu                | Current read-only LINE inspection: V4 `richmenu-461eef90d2d671571d441ab45e8d26fb` remains default; two menus listed, six areas each                                                                             |
| Real external effects    | No LINE message, alert, group send, menu change, participant change or deployment was performed                                                                                                                 |

## 12. Remaining operational risks and non-blocking conditions

1. Register and verify the five-minute monitor task before the first PRODUCTION resume. Assign one
   named person to review Admin Center and local alerts/events daily during the seven-day beta.
2. Keep optional monitor LINE alerts disabled until REAUD-002 is fixed and re-audited.
3. Treat any EMERGENCY_STOP without a matching audit as a real incident; inspect control, delivery
   outcomes and monitor state before resume. Track REAUD-001 for correction.
4. Explicitly accept that backups and their key remain on the same host: no offsite recovery, no
   full-server rebuild rehearsal and no measured full recovery time.
5. Keep group delivery/group pilot out of scope. Start with 3–5 participants and non-sensitive,
   non-critical data; FLOW must not be the sole reminder.
6. A new production label starts with an empty cohort. Re-add participants explicitly; never copy
   membership implicitly.
7. Manual LINE OA broadcasts can look like unexplained quota consumption and may deliberately trip
   the monitor at a discrepancy of three. Coordinate or avoid broadcasts during the beta.
8. Worker reboot recovery exists only after the separate persistence approval. Do not modify the
   inert PM2 daemon or `pm2.pid`.

## 13. Exact owner approvals before beta activation

In order:

1. **`Approve beta release deploy`** — deploy only this re-audited candidate, take/verify the
   pre-migration backup, apply the additive migration and leave worker DISABLED/control stopped.
2. **`Approve FLOW monitor task`** — register the five-minute SYSTEM task, run/verify one healthy
   cycle and confirm Admin Center plus local evidence. Do **not** add `-OwnerAlerts`.
3. **`Approve worker persistence`** — only if reboot recovery is wanted for this beta.
4. **`Approve production sending internal-beta-1 budget 200 until <yyyy-MM-dd>`** — retain reserve
   30, hourly 25 and daily 60 unless the owner reviews and approves different values.
5. Approve access individually, then explicitly add exactly 3–5 selected participants to the
   `internal-beta-1` cohort in the Owner Console after recent LINE authentication.
6. Explicitly accept the beta risks in section 12, including no offsite backup, local-only monitor
   alerting, REAUD-001 and disabled optional LINE alerts.
7. Review preflight, current audit/control reason, monitor health, cohort count, quota/budget and
   zero in-flight/uncertain state; then use the Owner Console reviewed **resume** action. That resume
   is the actual beta start.

`Approve monitor LINE alerts` is **not recommended and not authorized** by this re-audit until
REAUD-002 is corrected. Group sending, a group pilot and offsite backup remain separate decisions.

## 14. Final independent verdict

**CONDITIONAL GO — TECHNICALLY READY WITH EXPLICITLY DOCUMENTED NON-BLOCKING CONDITIONS**

This verdict is technical readiness for a tightly controlled internal beta only. It is not an
activation, a deployment approval, production-grade disaster-recovery acceptance or real-user
acceptance. Production remains inert pending the ordered owner decisions above.
