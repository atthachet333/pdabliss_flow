# EP05 — Controlled Internal Beta: Technical Activation Record and Owner Handover

**Date:** 2026-12-04 12:14–12:35 +07:00. **Authority:** owner approvals "Approve beta release
deploy", "Approve FLOW monitor task", "Approve worker persistence" (after the Codex targeted
re-audit, `docs/EP05-CODEX-INDEPENDENT-REAUDIT.md`: **CONDITIONAL GO**). Production sending,
monitor LINE alerts, group sending and participant enrolment were **not** authorized and were not
done.

**Status: PRODUCTION TECHNICALLY READY FOR CONTROLLED INTERNAL BETA — AWAITING COHORT ENROLLMENT,
RISK ACCEPTANCE AND OWNER SENDING ACTIVATION.** EP05 is not complete.

## 1. Deployed release

| Item      | Value                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release   | `20261204-111547-flow-a59e555` (`CURRENT_RELEASE.txt`), commit `a59e555c747c40162cc448c0cf30f2d6bf7431c0` — the re-audited candidate, not rebuilt |
| Previous  | `20261203-223608-flow-a8bc4eb` (rollback target; compatible with the upgraded schema)                                                             |
| Artifacts | web `3e83cad7…` (86), api `4ff6858d…` (264), worker `f406d9a1…` (9), shared `b43051aa…` (60) — manifest = on-disk recomputation = re-audit §8.2   |
| Context   | native Windows PowerShell 5.1, elevated, `S2A-SERVER\This PC`, Node 24.19.0                                                                       |

## 2. Pre-deployment verification (12:14–12:15)

Doctor 29 PASS / 0 FAIL (DB `pdabliss_flow` via `flow_prod_migrate`, MariaDB 12.3.3, UTC, FK on,
4 migrations, backup HEALTHY 9 h, worker DISABLED, clock 0.021 s, config ACL SYSTEM + owner
account). Grants are schema-level (`ON pdabliss_flow.*`), so the new tables need no grant change.
Control EMERGENCY_STOP v4; worker env without production or canary values; 0 in flight, 0
uncertain; 1 delivery (ACCEPTED, stage 4); LINE 1/300; FLOW month ledger 1. Baseline
`20261204-121457-baseline-pre-beta-deploy.json`.

## 3. Backup and restore

| Backup                                                                   | Result                                                                                                               |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `pdabliss_flow-production-20261204T051512Z-manual` (fresh)               | verify OK; restore drill into `pdabliss_flow_restore`: 26 tables, 4 migrations, 33 FKs, row counts match, 0 problems |
| `pdabliss_flow-production-20261204T051528Z-pre-migration` (by `migrate`) | SHA-256 `510bde76…`, recorded in the migration evidence                                                              |

## 4. Database migration (12:15:28)

Guarded `flow-migrate deploy` (worker stopped first, only `flow-worker`): **applied 1 migration**
`20261204090000_ep05_beta_safety`. After: 5 applied, 0 pending, 0 failed, 0 checksum mismatches, 0
unknown/out-of-order; 29 tables, 34 FKs, utf8mb4. Read-only verification: new tables
`notification_cohort_members` (PK, unique `(cohort,userId)`, `(cohort,removedAt)`, `(userId)`, FK →
`users` RESTRICT/CASCADE), `monitor_checks` (PK), `monitor_incidents` (PK, `(status,openedAt)`,
`(checkName,status)`); index `notification_deliveries(status,updatedAt)`. Data preserved: users 1,
appointments 1, deliveries 1, ledger 2026-12 = 1, audit 7, control EMERGENCY_STOP v4. **Cohort 0
rows, monitor tables 0 rows before the monitor ran** — nobody enrolled, nothing activated.
Evidence `20261204-121528-migrate-production.json`.

## 5. Application deployment

| Step                            | Result                                                                                                                                                                                                                                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| identity / control-init / start | PASS; control unchanged EMERGENCY_STOP; api + gateway started under the shared daemon 2228                                                                                                                                                                                          |
| verify                          | **33/33**, `20261204-121635-verify-production.json`                                                                                                                                                                                                                                 |
| promote                         | `CURRENT_RELEASE = 20261204-111547-flow-a59e555`                                                                                                                                                                                                                                    |
| persist                         | First attempt **refused by its safety gate**: my rehearsal processes `flow-reh-*` (from the morning rehearsal) would have entered the shared saved list. Stopped the FLOW rehearsal processes only (not overriding the gate), re-ran: PASS, 25 apps incl. new flow-api/flow-gateway |
| worker-start / worker-verify    | DISABLED **9/9**, `20261204-121751-worker-verify-production.json`                                                                                                                                                                                                                   |
| Public HTTPS                    | `/api/health` 200; `/api/v1/me`, `/admin/health`, `/admin/monitor`, `/admin/notifications/cohort` 401; POST cohort 401; `/.env`, `/release-manifest.json` 404; `/today`, `/admin/notifications` 200                                                                                 |
| Webhook                         | unsigned 401, bad signature 401, signed + correct destination (empty events) 200, signed + wrong destination 403                                                                                                                                                                    |
| Sally assets / Flex             | 33/33 images byte-identical, gallery 404; 144 payloads valid, no leaks, deep links 144/144                                                                                                                                                                                          |

## 6. Autonomous monitoring

Registered `PDA BLISS FLOW Monitor` (`flow-monitor-task.ps1 -Register -Approval 'Approve FLOW
monitor task'`, **no `-OwnerAlerts`**): SYSTEM, RunLevel Highest, every 5 min (PT5M), limit PT4M,
`IgnoreNew`; runner `shared\flow-monitor-runner.ps1` (ACL SYSTEM + Administrators only) resolves
`CURRENT_RELEASE.txt` each run, passes the protected env path, `-EventLog`, no `-Alerts`.
`FLOW_MONITOR_ALERTS` not set.

| Evidence                                    | Result                                                                                                                                                                                             |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manual pre-check (12:19, agent shell)       | INFO, 15 checks, nothing contained, external alerts "not enabled"                                                                                                                                  |
| **First scheduled run** 12:21:17 (SYSTEM)   | task result 0; `latest.json` level INFO, ran, 15 checks, contained false; facts collected as SYSTEM (PM2 worker online/DISABLED, expected DISABLED from the journal, clock 0.022 s, backup 05:15Z) |
| Admin Center data (service code, read-only) | level INFO, `stale: false`, 15 checks, 0 incidents                                                                                                                                                 |
| Doctor                                      | `monitor.schedule` Ready, `monitor.latest` PASS (age 1.7 min)                                                                                                                                      |
| `ALERTS.log` / Windows events               | none — no alert has occurred. The event path (`eventcreate`, source FLOW-Monitor, ID 905) is configured but **not yet exercised in production** (no test alert was fabricated)                     |
| Second scheduled run 12:26:18 (SYSTEM)      | task result 0; INFO, ran, nothing contained; `worker.process` saw the crash-test restart (1, below the WARNING threshold 5); `monitor.previous` linked to 12:21 run; control EMERGENCY_STOP v4     |

## 7. Worker startup persistence

`worker-persist` with "Approve worker persistence": PASS — worker online DISABLED from this
release, autorestart, unrelated applications unchanged. `dump.pm2` backed up first
(`C:\Users\This PC\.pm2\dump.pm2.flow-ep05-20261204-122159.bak`). Independent diff of the saved
lists: 25 → 26, **only `flow-worker` added** (mode DISABLED, no label, 0 secret-like keys); all 25
other saved definitions identical. Boot mechanism (read-only): SYSTEM task `\PM2 Auto Resurrect
Boot` (boot trigger, `C:\Scripts\pm2-resurrect.ps1`: `PM2_HOME=C:\Users\This PC\.pm2`, `pm2
resurrect`), unchanged. Worker-only recovery: production worker process killed → PM2 restarted it
(restarts 1) from this release, DISABLED, `production: null` in the start-up log, control still
EMERGENCY_STOP v4. **No server reboot was performed or claimed.** Fail-closed launch, expiry,
clock/quota gating and retry/duplicate protection are the reviewed, tested code paths
(`scripts/ecosystem.test.mjs`, worker/runtime tests, EP03/EP05 suites) — unchanged by this
activation. Daemons 2228 / 32820 and `pm2.pid` untouched; no new daemon.

## 8. Final state (12:23)

Doctor **30 PASS / 0 FAIL**. Release `a59e555`; 5 migrations; API/gateway healthy; worker DISABLED,
persisted; monitor registered and healthy; **EMERGENCY_STOP v4**; no PRODUCTION worker or
authorization; cohort 0; deliveries `{"ACCEPTED":1}`; **LINE 1/300** (no new message); group
sending off; monitor LINE alerts off; Rich Menu default V4 `richmenu-461eef90…` (image
`28af8691…`), no per-user override. Non-interference vs the pre-deploy baseline: only difference
"ports 36768, 36769 no longer listening" = the FLOW rehearsal processes stopped in §5; unrelated
PM2 apps, services and 21 public hostnames unchanged (`pos-app` was already stopped before).

## 9. Remaining findings and beta conditions

- **REAUD-001 (P2)** — automatic EMERGENCY_STOP and its audit are not atomic. Any stop without a
  matching "บันทึกความปลอดภัย" entry is a real incident: review before resume. Backlog.
- **REAUD-002 (P2)** — optional monitor LINE alerts: cap counts incidents not messages; rejected
  alerts marked alerted. Alerts stay **disabled**. Backlog.
- Conditions: named daily reviewer; local-only alerting; no offsite backup; no group sending; FLOW
  not the sole reminder; no real reboot test; no manual LINE OA broadcasts during the beta.

## 10. Owner checklist (everything still needed, in order)

1. **Choose the start date** (day 1 = the day you resume). Approval expiry = start + 8 days.

   | Start (day 1) | Day 7 (last day) | `until` in the phrase |
   | ------------- | ---------------- | --------------------- |
   | 2026-12-05    | 2026-12-11       | 2026-12-13            |
   | 2026-12-07    | 2026-12-13       | 2026-12-15            |

2. **Send the sending approval** (example for a 2026-12-05 start):
   **`Approve production sending internal-beta-1 budget 200 until 2026-12-13`**
   The agent then runs `worker-production` (reserve 30, hourly 25, daily 60), `worker-verify`, and
   re-runs `worker-persist` under the existing persistence approval (a production start replaces
   the persisted DISABLED worker). Delivery stays EMERGENCY_STOP.
3. **Approve access** of each participant (`/admin/requests` → ทบทวนและอนุมัติ → อนุมัติ).
4. **Add 3–5 participants** (`/admin/notifications` → ผู้ร่วมทดลองที่รับแจ้งเตือนจริง → เพิ่ม).
   Exact labels: `docs/beta/owner-guide-th.md`.
5. **Accept or decline the risks** with the sentence in `docs/beta/owner-risk-acceptance.md`,
   naming the daily reviewer.
6. **Send the participant notice** (`docs/beta/participant-notice-th.md`) and the feedback form
   (`docs/beta/feedback-template-th.md`) in the company chat.
7. **Resume** (= beta start): `/admin/notifications` → การควบคุมการส่ง → เริ่มส่งต่อ → reason →
   tick "ฉันตรวจสอบสาเหตุของการหยุดฉุกเฉินแล้ว และยืนยันให้เริ่มส่งใหม่" → ยืนยัน. Before that,
   check the monitor card shows no open incident and the cohort count is right.
8. **Daily (named reviewer, ~2 min):** owner guide §5.
9. **End:** tell the agent (worker-production-end) or press หยุดฉุกเฉิน.
