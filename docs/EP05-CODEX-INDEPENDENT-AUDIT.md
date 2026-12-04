# EP05 — Codex Independent Production Readiness Audit

**Audit time:** 2026-12-03 23:42 +07:00  
**Auditor:** Codex, independent release/security/reliability review  
**Repository:** `D:\S2A_PROJECT\pdabliss_flow`  
**Candidate reviewed:** `20261203-232216-flow-af5336d` / `af5336dc3e199d58c9edf53169ebb5415bed958f`  
**Production observed:** `20261203-223608-flow-a8bc4eb` / `a8bc4eba19e6f15a48593c9d22675ac6a14e00a4`

## 1. Executive summary

The candidate is not ready to activate permanent PRODUCTION sending. Authentication, direct API
authorization, private/workspace isolation, reminder lifecycle handling, persistent retry keys,
send-time authorization, group refusal, provider-reserve accounting, webhook validation, Flex
privacy, release immutability and shared-server deployment hygiene have substantial automated and
rehearsal evidence. The full unit gate, the 95-test MariaDB gate, typecheck, lint, formatting,
production build and secret scan passed again during this audit.

Three independently reproduced P1 blockers remain:

1. The stated monthly FLOW budget is scoped to the mutable approval label, so changing the label
   in the same month resets the budget.
2. An uncertain outcome does not stop the current claimed batch, and repeated failures are counted
   only within one tick; four consecutive failures split 2+2 across ticks leave control RUNNING.
3. PRODUCTION has no durable beta-cohort binding. It deliberately sends to every normally
   authorized active private destination, not only the owner-approved 3–5 beta identities.

No P0 was observed and no real LINE message was sent. Because unresolved P1 blockers exist, the
candidate must not be deployed or activated.

## 2. Verified repository and release identities

| Item                   | Independent result                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Host / context         | Native Windows on `S2A-SERVER`, PowerShell 7.6.9, Node 24.19.0; audit account `s2a-server\codexsandboxoffline`           |
| Checkout               | `D:\S2A_PROJECT\pdabliss_flow`, branch `main`, initially clean                                                           |
| Remote                 | `https://github.com/atthachet333/pdabliss_flow`                                                                          |
| HEAD / origin          | Both `d54ff6ce5a4c633fa52e0ad8cda5757bf0dcf07a`                                                                          |
| Implementation commits | `d6672c3` and `af5336d` present with the reported subjects and parentage                                                 |
| Candidate              | Manifest commit is `af5336d…`; recomputed web/API/worker/shared tree digests all match the immutable manifest            |
| Current production     | `CURRENT_RELEASE.txt` and doctor identify `20261203-223608-flow-a8bc4eb`; recomputed artifact digests match its manifest |
| Rehearsal              | Candidate verify 35/35 and DISABLED worker verification passed in preserved evidence                                     |

The candidate is staged only. It is not the current production release.

## 3. Audit scope and method

The audit inspected the EP05 handover, progress journal, beta plan, runbook, activation checklist,
Sally design record, the complete `d6672c3^..af5336d` change, notification engine/store/worker,
authentication and authorization services, webhook/privacy paths, PM2/deployment tooling, backup
task, manifests and recent production/rehearsal evidence.

Mutation tests used only the in-memory store and the configured MariaDB test database. The
additional adversarial fixture is `.qa/ep05-audit/uncertain-batch.test.ts` and is Git-ignored.
Production access was read-only: health/status/quota/rich-menu inspection and sanitized evidence.
No deployment, PM2 mutation, database write, LINE push, service restart, route change or startup
persistence change was performed.

## 4. Production safety state

Observed at approximately 23:25–23:35 +07:00:

| Control                     | Result                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| API / gateway               | Healthy; public `/api/health` 200 and loopback ownership verified by the last privileged doctor |
| Rich Menu                   | LINE read-only inspection: default is V4 `richmenu-461eef90d2d671571d441ab45e8d26fb`, six areas |
| Release                     | Approved Sally release `20261203-223608-flow-a8bc4eb` remains deployed                          |
| Worker                      | Online from the deployed release in `DISABLED`, zero restarts in privileged doctor evidence     |
| Persistent delivery control | `EMERGENCY_STOP`, version 4                                                                     |
| Production authorization    | No active PRODUCTION session; candidate preflight only                                          |
| Canary                      | Historical canary spent/expired; no active canary authorization                                 |
| Group delivery              | Code-disabled for PRODUCTION; production has zero active group destinations                     |
| Deliveries                  | One total historical delivery, `ACCEPTED`; no uncertain or in-flight delivery                   |
| LINE quota                  | Read directly: 1 of 300; ledger committed 1, reserved 0, discrepancy 0                          |
| Candidate preflight         | PASS with budget 200/reserve 30; one ACTIVE user/private destination; seven-day forecast 0      |

The current Codex account cannot attach to the SYSTEM-owned PM2 named pipe and deliberately did not
run PM2 CLI, which would risk creating a third daemon. PM2 state above is corroborated by the
privileged 23:25 doctor evidence plus current HTTP, database and provider reads. This limitation did
not prevent verification of the candidate defects or the safety state.

## 5. Independent test results

| Gate                                  | Result                                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                            | PASS: all workspace unit suites and deployment-script suites                                                                      |
| `npm run test:db`                     | PASS: 95/95 on isolated MariaDB, including authorization isolation, races, process interruption and eight PRODUCTION policy tests |
| `npm run typecheck`                   | PASS                                                                                                                              |
| `npm run lint`                        | PASS                                                                                                                              |
| `npm run format:check`                | PASS                                                                                                                              |
| `npm run build`                       | PASS; production bundle excludes showcase routes/code                                                                             |
| `npm run check:secrets`               | PASS; 390 files                                                                                                                   |
| Adversarial audit tests               | 3/3 reproduced the current unsafe behavior described in AUD-001 and AUD-002                                                       |
| Candidate manifest recomputation      | PASS                                                                                                                              |
| Read-only production preflight/status | PASS for current inert state; LINE 1/300, discrepancy 0                                                                           |
| LINE rich-menu inspection             | PASS; V4 is the current default                                                                                                   |

Passing existing tests does not negate the P1 cases: the repository test at
`apps/api/tests/support/ep03.ts:1315` explicitly expects PRODUCTION to send without an allow-list,
and existing breaker tests do not place additional claimed messages after the first uncertainty or
split failures across ticks.

## 6. Detailed findings

### AUD-001 — P1 — Monthly FLOW budget resets when the approval label changes

- **Affected component:** production quota reservation.
- **References:** `apps/api/src/notifications/engine.ts:258-270`,
  `apps/api/src/notifications/engine.ts:726-747`, `apps/api/src/store/prisma.ts:1231-1240`,
  `.qa/ep05-audit/uncertain-batch.test.ts:58-95`.
- **Reproduction evidence:** with `monthlyBudget=1`, one reminder was accepted under `beta-a`.
  Starting an otherwise identical policy under `beta-b` in the same quota month accepted a second
  reminder. Fake-provider calls = 2 and the month ledger `committedTotal` = 2. The adversarial test
  passed on the current candidate.
- **Expected:** one owner-approved monthly FLOW budget applies across restarts, renewed approvals
  and label changes until the Bangkok quota month rolls over.
- **Actual:** the cap query keys usage by `<label>-<YYYY-MM>`. A new valid label starts usage at zero.
- **Business impact:** FLOW can exceed the owner's stated 200-message monthly budget. The provider
  reserve still limits the eventual LINE total, but it is not a substitute for the explicit FLOW
  budget or cost authorization.
- **Recommended fix:** enforce the production monthly cap against a label-independent, locked
  monthly counter (or all PRODUCTION commitments for the quota month), including conservative
  uncertain commitments and concurrent reservations. Keep the label as audit metadata only.
- **Required regression test:** two labels, restarts and two worker connections in one month must
  share one cap; a Bangkok month rollover must create a fresh cap without carrying reservations
  incorrectly.
- **Beta blocking:** **Yes**.

### AUD-002 — P1 — Emergency containment is delayed and failure history is not durable

- **Affected component:** production notification worker circuit breaker.
- **References:** `apps/api/src/notifications/engine.ts:366-383`,
  `.qa/ep05-audit/uncertain-batch.test.ts:6-55`.
- **Reproduction evidence A:** the first of three claimed sends returned an outcome that became
  `DELIVERY_UNCERTAIN`; the same tick then made two more provider calls and recorded both ACCEPTED
  before setting EMERGENCY_STOP.
- **Reproduction evidence B:** four provider rejections processed with `batchSize=2` yielded two
  FAILED in each of two consecutive ticks. The threshold of three was never reached in either tick,
  all four provider calls occurred, and control remained RUNNING.
- **Expected:** the first uncertain outcome stops further transport immediately. Repeated failures
  are counted across tick/process boundaries so a persistent outage cannot evade containment.
- **Actual:** the engine finishes the complete claimed batch before checking uncertainty, and the
  failure counter is the current tick's local `outcomes` object only.
- **Business impact:** FLOW can continue sending during an unknown provider state or persistent
  rejection pattern. This increases duplicate/uncertain-delivery exposure, quota consumption and
  incident scope precisely when automatic containment is required.
- **Recommended fix:** trip the persistent control immediately after recording the first uncertain
  outcome, release all remaining unstarted claims, and stop the loop. Store/reset a bounded
  consecutive-failure counter transactionally so it survives ticks, workers and process recovery.
- **Required regression test:** after the first uncertain outcome, provider call count must remain
  one; a 2+1 failure sequence across ticks and across a worker restart must trip an audited
  EMERGENCY_STOP before any fourth call.
- **Beta blocking:** **Yes**.

### AUD-003 — P1 — PRODUCTION authorization is not bound to the selected beta cohort

- **Affected component:** permanent production authorization / participant scope.
- **References:** `apps/api/src/notifications/engine.ts:108-125`,
  `apps/api/src/notifications/engine.ts:258-270`, `apps/worker/src/config.ts:185-218`,
  `apps/api/tests/support/ep03.ts:1287-1329`, `docs/EP05-INTERNAL-BETA.md:48-56`.
- **Reproduction evidence:** the unit and MariaDB suites both pass the explicit case “sends an
  authorized private reminder once, **without an allow-list**.” `ProductionConfig` carries label,
  expiry and limits only; `policy()` sets `allowList: null`.
- **Expected:** the durable production approval is bound to the exact owner-selected 3–5 beta
  identities/destinations, while ordinary authorization is independently rechecked at send time.
- **Actual:** every normally eligible ACTIVE private destination is in scope. Normal account access
  approval is implicitly treated as beta sending approval, with no separate durable cohort record.
- **Business impact:** an ACTIVE user outside the selected pilot can receive real production
  reminders during the beta. This exceeds the approved activation scope even though workspace and
  destination authorization are otherwise valid.
- **Recommended fix:** persist an owner-audited beta cohort (prefer user IDs plus current private
  destination resolution), bind the production approval to a cohort version/hash, validate it on
  worker startup, and recheck cohort membership immediately before transport.
- **Required regression test:** an ACTIVE non-cohort user is suppressed; a cohort user sends; cohort
  removal, destination replacement, suspension and restart take effect immediately without
  widening scope.
- **Beta blocking:** **Yes**.

### AUD-004 — P2 — Monitoring and backup failure detection require a human polling workflow

- **Affected component:** worker/backup/quota operational monitoring.
- **References:** `apps/worker/src/index.ts:112-145`, `scripts/flow-backup-task.ps1:22-50`,
  `docs/EP05-OPERATIONS-RUNBOOK.md:16-27`, `docs/EP05-INTERNAL-BETA.md:119-153`.
- **Reproduction evidence:** worker quota/tick failures are written to local logs/heartbeat only;
  heartbeat-write errors are swallowed. The backup task records an exit code/status/log for the
  doctor. The runbook assigns detection to an “agent daily check” and an owner opening Admin Center.
  No independent scheduled monitor sends an alert for stale heartbeat, repeated restart, backup
  failure/age, clock hold or quota discrepancy.
- **Expected:** actionable failures are detected when neither Claude Code nor Codex is running.
- **Actual:** durable state exists, but notification of that state depends on manual polling or a
  participant noticing a missed reminder.
- **Business impact:** a crashed/non-persisted worker or failed backup may remain unnoticed long
  enough for reminders to expire or recovery coverage to degrade.
- **Recommended fix:** add a separate, durable scheduled health check with an owner-visible alert
  channel for stale heartbeat, PM2 restart exhaustion, backup failure/age, quota discrepancy and
  degraded clock. The monitor must not use the notification worker it is monitoring.
- **Required regression test:** simulate each failed condition with the worker stopped and verify
  one bounded, privacy-safe alert plus recovery/clear behavior.
- **Beta blocking:** **No**, only if the owner explicitly accepts and performs a named daily check
  throughout the seven-day pilot. It is not acceptable as the long-term production design.

## 7. Security and privacy assessment

- LINE ID tokens are verified server-side for issuer, audience and identity; sessions are
  persistent, cookie/CSRF/origin guarded, and privileged writes require recent LINE login.
- Direct API tests cover NEW/PENDING/REJECTED/SUSPENDED/REVOKED states, invitation single use and
  races, session revocation, role enforcement and replay protection.
- The 95-test MariaDB suite confirmed family/company/personal isolation across list, detail,
  calendar, search, counts and activity data. A global owner cannot read a member's private
  appointment solely because of global role.
- Audit metadata is allow-listed and delivery/admin views redact titles, amounts, private
  recipients and raw LINE IDs where the viewer lacks content access.
- Webhook processing verifies raw-body HMAC before parsing/effects, verifies Sally's destination,
  bounds/malformed payloads, deduplicates transactionally and stores event metadata/type only.
- Deployed-build evidence validates 144 Sally payload combinations with no privacy-safe leak;
  notes are never included. PRODUCTION refuses group sending.

No independently reproduced security/privacy isolation defect was found. AUD-003 is an activation
authorization-scope defect and remains P1 even though content authorization itself works.

## 8. Production sending assessment

The positive gates are sound in isolation: production-target checks exist in worker config and
runtime; approval label/phrase and expiry are validated; a push client exists only in a sending
mode; control, authorization context, appointment version, content policy, destination target,
lease, expiry, retry-key age, quota month and approval expiry are rechecked immediately before
transport. Groups are rejected both at construction and dispatch.

Permanent activation is nevertheless blocked by AUD-001, AUD-002 and AUD-003. The current
production preflight passing only proves that today's inert state is safe; it does not repair these
candidate logic defects.

## 9. Worker recovery and duplicate-delivery assessment

- Claiming is conditional and MariaDB-tested across independent connections.
- A SENDING crash retains one retry key; a possible provider acceptance commits quota
  conservatively and retries only within LINE retry-key validity and the same unambiguous month.
- The `af5336d` correction keeps a possibly sent retry `DELIVERY_UNCERTAIN` when approval or other
  authorization closes. Process-interruption tests cover before acceptance, response in transit,
  after response, repeated interruption, expiry, retry-key expiry and revocation.
- PM2 PRODUCTION configuration uses bounded exponential restart and rejects expired/incomplete
  configuration. Reboot resurrection is not currently authorized; worker persistence remains an
  explicit owner approval and must be rehearsed after remediation.
- Database/clock/quota unavailability fails closed, but the lack of proactive alerting is AUD-004.

## 10. Quota and monitoring assessment

The quota ledger row lock serializes reservations across workers; provider readings use a
high-water mark; reserved/committed amounts persist through worker restarts; stale/unavailable
provider data fails closed; the reserve, hourly and daily values are checked before SENDING.

The proposed settings are reasonable for the stated workload after fixes: monthly 200 plus reserve
30 leaves 69 of the 300 quota after the historical message; hourly 25 exceeds the estimated
06:00 burst of 15; daily 60 exceeds the expected daily load. AUD-001 currently invalidates the
monthly guarantee, and AUD-004 means discrepancy/restart/backup recommendations are not autonomous.

## 11. Backup and disaster-recovery limitations

Privileged doctor evidence at 23:25 reports five copies, latest healthy and less than one hour old,
the daily SYSTEM task Ready, protected production configuration ACLs, and a previously recorded
encrypted backup verification plus isolated restore drill. Retention is 14 daily + 8 weekly.

There is no offsite copy. Database, encrypted backups and backup key remain on the same server, so
host loss, storage loss, ransomware or destructive administrator compromise can remove all copies.
This is not full disaster recovery. No independently measured offsite recovery time exists. For a
seven-day, 3–5-person pilot this may be an explicit owner-accepted limitation only if participants
start with non-sensitive/non-critical data and understand that FLOW is not the sole reminder. It
must not be represented as production-grade DR.

## 12. Shared infrastructure assessment

- The serving PM2 daemon is SYSTEM PID 2228. PID 32820 is an inert, non-serving daemon supervised
  by nothing; `pm2.pid` points to it. FLOW tooling correctly avoids the pid file and daemon-wide
  operations.
- The 23:25 doctor saw 25 PM2 apps, FLOW API/gateway/worker owned by FLOW, clean allow-listed PM2
  environments and no secrets. The worker is not in startup persistence.
- MariaDB is shared and was not restarted. Production identity is `pdabliss_flow` through the
  guarded local account, UTC, four managed migrations, 26 tables/33 foreign keys. No PUBLIC grant
  or service change was made.
- FLOW listeners are loopback-only on 6768/6769; Cloudflare maps only the existing FLOW hostname.
- Non-interference evidence shows unrelated PM2 apps, services, tunnels and public hosts unchanged.
  The sole recorded delta was TCP 2869 disappearing. Evidence identifies it as the manual/stopped
  Windows UPnP Device Host/HTTP.sys listener, not a FLOW-owned process or port. No causal FLOW code
  path was found; monitor it as shared-host inventory drift, but do not change the service for FLOW.

## 13. Required remediation

Before another readiness decision:

1. Fix AUD-001 and add label-change/concurrency/restart/month-rollover MariaDB tests.
2. Fix AUD-002 and add immediate-stop plus cross-tick/process failure-counter tests.
3. Implement AUD-003 with a durable owner-audited cohort and send-time cohort recheck.
4. Re-run unit, MariaDB, typecheck, lint, format, build, secret scan and all new adversarial tests.
5. Build a new immutable candidate from the pushed fix commit; verify manifest and rehearse API,
   gateway and DISABLED/PRODUCTION-start-fail-closed worker behavior.
6. Repeat independent review. Do not deploy or activate the current candidate.

AUD-004 may be handled as a documented pilot condition only with a named human duty and escalation
window; durable alerting remains required before broader production use.

## 14. Remaining owner approvals

No activation approval should be exercised until the three P1s are fixed and independently
re-reviewed. Afterwards the owner still must separately approve: the reviewed beta release deploy,
worker startup persistence, exact cohort, PRODUCTION label/expiry/budget/limits, explicit resume
from EMERGENCY_STOP after reviewing the audit reason, and acceptance of the no-offsite-backup and
manual-monitoring pilot limitations.

## 15. Real-user beta acceptance scope

Technical readiness is distinct from user acceptance. After remediation, the seven-day beta may
collect real evidence for sign-in/access approval, private/workspace isolation, create/edit/cancel,
calendar/search, default/custom reminders, recurrence, bills/paid suppression, refined Sally on
devices, Rich Menu navigation and mobile usability. Group delivery remains excluded. Any privacy,
unauthorized delivery, duplicate or isolation report is P0 containment; any missed/systemic
delivery or recovery failure is P1. Untested cases remain explicitly not accepted.

## 16. Final verdict

**NO GO — BETA-BLOCKING FINDINGS REQUIRE REMEDIATION**

### Concise implementation-agent handover

Reproduce with:

```powershell
npx tsx --test .qa/ep05-audit/uncertain-batch.test.ts
```

The three tests currently pass by asserting the unsafe candidate behavior: budget 1 is spent twice
after a label change; two messages are accepted after the first uncertain outcome in the same
batch; four failures split across ticks leave RUNNING. In addition, existing memory/MariaDB tests
prove the intentional no-allow-list behavior. Fix the product code without weakening destination
authorization, retry-key persistence, quota locking or group refusal, then add the required
regressions and produce a new immutable candidate.
