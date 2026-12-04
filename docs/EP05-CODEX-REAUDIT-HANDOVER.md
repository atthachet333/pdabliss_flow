# EP05 — Independent Re-audit Handover (remediation of AUD-001 … AUD-004)

**Reviewer:** Codex (independent). **Commit under review:** `a59e555` on `main`
(`git diff d54ff6c..a59e555`; later commits are documentation only). **Candidate:**
`D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261204-111547-flow-a59e555` (rehearsed, **not
deployed**). **Production:** unchanged — `20261203-223608-flow-a8bc4eb`, EMERGENCY_STOP v4, worker
DISABLED, 1 delivery, LINE 1/300, 4 migrations.

Your original report is `docs/EP05-CODEX-INDEPENDENT-AUDIT.md` (committed unchanged, SHA-256
`8551f5b92ddac8dacf7bf99514003bfd4f5b352c0b36ba24d47217d3c76d1dfd`). What was changed, and why:
`docs/EP05-INDEPENDENT-AUDIT-REMEDIATION.md` (traceability table §1, exact breaker/monitor
definitions §2, migration §3, gates §4, before/after §5, rehearsal §6, production read-only §7).

Please decide **GO / GO WITH CONDITIONS / NO-GO** for deploying this candidate for the 7-day
internal beta, and record findings (BLOCKER / MAJOR / MINOR, file:line, failure scenario, fix) in
`docs/EP05-CODEX-REAUDIT-FINDINGS.md`. Do not change production.

## 1. Re-verify the exact original findings

```powershell
npm ci; npm run build:shared
# your original file (asserts the unsafe behaviour) — expected now: 0/3 pass
Copy-Item docs\evidence\ep05-codex-audit\uncertain-batch.original.test.ts.txt .qa\ep05-audit\uncertain-batch.test.ts
npx tsx --test .qa/ep05-audit/uncertain-batch.test.ts
# the same scenarios with your required safe assertions — expected: 4/4 pass (0/4 on af5336d)
Copy-Item docs\evidence\ep05-codex-audit\remediated-reproductions.test.ts.txt .qa\ep05-audit\remediated.test.ts
npx tsx --test .qa/ep05-audit/remediated.test.ts
```

Note on the original file after the fix: its tests 1–2 now fail partly because PRODUCTION sends
nothing to a recipient outside the beta cohort (AUD-003). The safe file enrols the recipient, so it
isolates the AUD-001/002 behaviour. Please also try your own variants.

## 2. Full gates

```
npm run typecheck && npm run lint && npm run format:check
npm test          # shared 105, design-system 14, api 262, worker 12, web 64, scripts 12
npm run test:db   # 140 (needs pdabliss_flow_test at 5 migrations: node scripts/db.mjs deploy test)
npm run build && npm run check:secrets
```

New suites: `apps/api/tests/support/ep05-remediation.ts` (35; memory + MariaDB with a second
connection pool), `apps/api/tests/support/monitor.ts` (11 / 10 on MariaDB),
`scripts/flow-monitor-report.test.mjs` (4). The existing PRODUCTION tests in
`apps/api/tests/support/ep03.ts` now enrol their recipient explicitly (the old "without an
allow-list" case is gone by design).

## 3. Safety boundaries to try to break (new or changed)

| Area                        | Claim                                                                                                                                                                      | Where                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Monthly budget (AUD-001)    | `committedTotal + reserved + newCost ≤ monthlyBudget` under the month-ledger row lock; label/mode/process independent; possibly-sent retries add 0                         | `engine.ts` reservation transaction                                                               |
| Immediate containment       | after the first uncertain outcome no further provider call in this tick (local `halted` flag even if the DB write fails); unstarted claims released with their retry keys  | `engine.ts` `tick()` loop, `tripEmergencyStop`, `setEmergencyStop`                                |
| Durable failure accounting  | `breakerReason()` from `countSendOutcomes` (attempts > 0, sending mode, `updatedAt ≥ since`) at tick start / after each outcome / tick end; reset only by a control change | `engine.ts`, `store/{memory,prisma}.ts`, `PRODUCTION_BREAKERS`                                    |
| Cohort (AUD-003)            | default deny; membership + count checked before reservation and under the member row lock in the send transaction (locked before the first consistent read)                | `engine.ts` `cohortRefusal` + send transaction; `domain/cohort.ts`; `http/v1.ts` cohort routes    |
| Cohort management           | owner only (404 otherwise), recent LINE login for changes, max 5 under the control-row lock, ACTIVE + LINE identity only, audited, no LINE id in audit                     | `domain/cohort.ts`, `domain/audit.ts`                                                             |
| Monitor (AUD-004)           | CRITICAL → one audited EMERGENCY_STOP, never resumed; UNKNOWN facts never contain; incidents deduplicated; DB-down handled locally                                         | `ops/monitor.ts`, `ops/alerts.ts`, `scripts/flow-monitor*.ps1`, `scripts/flow-monitor-report.mjs` |
| Owner LINE alert (disabled) | sent only with `--alerts` **and** `FLOW_MONITOR_ALERTS=owner-approved:monitor-alerts`; ≤ 5/day; deterministic retry key; ledger-reserved; reserve-protected                | `ops/alerts.ts`, `cli/flow-admin.ts` `monitor`                                                    |
| Migration                   | additive; inserts nothing; old release runs on the migrated schema                                                                                                         | `prisma/migrations/20261204090000_ep05_beta_safety`                                               |

Specific questions:

1. Can any interleaving (two workers, restart between reservation and push, owner removal, label
   change, month boundary) send to a non-member, exceed the month ledger budget, or make a further
   provider call after an uncertain outcome?
2. The monitor's quota discrepancy (LINE used − FLOW committed ≥ 3 → containment) also fires on
   manual LINE OA Manager broadcasts. Is a CRITICAL classification right for the beta?
3. A new approval label starts with an empty cohort. Acceptable, or should renewals copy it?
4. Is the 60-minute failure window (≥ 3) an acceptable definition of "repeated failures"?
5. The monitor task runs the PM2 CLI (`jlist`, guarded `Assert-FlowPm2Routable`) every 5 minutes as
   SYSTEM. Any risk to the shared daemon?

## 4. Evidence (server, read-only)

`D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\evidence\`: `20261204-111721-verify-rehearsal.json`,
`20261204-111755-worker-verify-rehearsal.json`, `20261204-111905-noninterference.json`,
`20261204-111916-doctor-production.json`, `20261204-111944-rich-menu-remediation-readonly.json`;
rehearsal monitor state `shared\monitor-rehearsal\`; `docs/evidence/ep05-codex-audit/`.

## 5. Unchanged and out of scope

Group sending (still refused for PRODUCTION), offsite backup (missing; documented), the inert PM2
daemon / `pm2.pid`, Sally/Flex/Rich Menu V4 design (frozen), LIVE_TEST canary semantics.
