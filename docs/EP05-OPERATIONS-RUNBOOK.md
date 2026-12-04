# EP05 — Operations Runbook (internal beta and production sending)

Revised 2026-12-04 for the independent audit remediation (`docs/EP05-INDEPENDENT-AUDIT-REMEDIATION.md`):
the beta cohort (AUD-003), durable breakers (AUD-001/002) and the FLOW monitor (AUD-004). Applies
to a release that contains commit `a59e555` or later; the current production release `a8bc4eb`
has none of these features.

All commands run on S2A-SERVER from Windows PowerShell 5.1 by the agent or an operator, never by
beta participants. Paths: repository `D:\S2A_PROJECT\pdabliss_flow`, FLOW root
`D:\S2A_PROJECT\PDA_BLISS_FLOW`, evidence `...\PDA_BLISS_FLOW\shared\evidence`, monitor state
`...\PDA_BLISS_FLOW\shared\monitor` (`latest.json`, `ALERTS.log`), journal `deploys.log` + the
deployment journal, logs `...\PDA_BLISS_FLOW\logs`.

```
$D   = 'D:\S2A_PROJECT\pdabliss_flow\scripts\flow-deploy.ps1'
$REL = (Get-Content D:\S2A_PROJECT\PDA_BLISS_FLOW\CURRENT_RELEASE.txt -TotalCount 1).Trim()
```

Never: `pm2 kill`, `pm2 update`, `pm2 resurrect`, `pm2 restart all`, `pm2 delete all`; never touch
other PM2 applications, `pm2.pid`, Cloudflare routes, MariaDB PUBLIC grants or other databases.

## 1. Monitoring (automatic — no daily agent check required)

The scheduled task **PDA BLISS FLOW Monitor** (every 5 minutes, SYSTEM, FLOW only; registered with
`scripts\flow-monitor-task.ps1 -Register -Approval 'Approve FLOW monitor task'`) runs
`scripts\flow-monitor.ps1` of the current release. It does not use the notification worker.

| Where the owner sees it                                           | What                                                                                    |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Owner Console → การแจ้งเตือน → "การเฝ้าระวังระบบ"                     | overall level, last run, open incidents (with "หยุดฉุกเฉินแล้ว" when contained), all checks |
| `shared\monitor\ALERTS.log`                                       | one line per new alert; also written when the database is down                          |
| Windows Event Viewer → Application, source `FLOW-Monitor`, ID 905 | the same new alerts                                                                     |
| LINE (optional, separately approved)                              | ≤ 5 short owner alerts per day from the monitor itself                                  |

Levels and thresholds: `docs/EP05-INDEPENDENT-AUDIT-REMEDIATION.md` §2. WARNING = look today;
CRITICAL = sending already stopped (EMERGENCY_STOP, audited `kind: monitor`), investigate before any
resume. "ไม่ทราบสถานะ"/stale on the card = the monitor itself has not reported for 20 minutes:
check the task (`scripts\flow-monitor-task.ps1 -Show`) and `ALERTS.log`.

Until the task is approved and registered, the pilot condition of the audit applies: a named
person runs `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-monitor.ps1` (same
result, one run) once a day and reads the card.

Manual deep check (optional): doctor `scripts\flow-doctor.ps1 -Target production` (29+ PASS,
`monitor.latest` PASS) and `flow-admin production-status --label internal-beta-1 --hours 24`
(`monthUsed` within budget, `cohort` 3–5, `uncertainTotal` 0, `discrepancy` 0–1,
`circuitBreakerTripsSince` 0).

## 2. Emergency stop (any doubt → stop first)

- Owner (phone): Admin Center → การแจ้งเตือน → หยุดฉุกเฉิน.
- Server: `node apps/api/dist/cli/flow-admin.js emergency-stop --confirm` (audited, never resumes).
- Full containment (also takes the worker out of PRODUCTION):
  `powershell ... -File $D -Target production -Release $REL -Step worker-production-end -Confirm production`
  → EMERGENCY_STOP, worker restarted DISABLED.

EMERGENCY_STOP blocks every new LINE request, including retries, from the moment it is saved (each
worker re-checks it inside every send transaction). A request already handed to LINE cannot be
recalled; it is recorded as LINE answers. Queued reminders past their 10-minute window expire with
reason `emergency-stop` and are never sent late.

## 3. Safe resume

Only the owner, from the Owner Console, after reading why it stopped (audit log reason
"Circuit breaker: …" or "FLOW monitor: …", the monitor card, this runbook): การแจ้งเตือน → resume →
tick the review box. Before resuming after a P0: fix released and verified, or the cause proven
harmless. A resume starts a new breaker count; an uncertain delivery is never re-sent.

## 4. Automatic stops (durable; nothing resets on restart, tick or label change)

| Trigger                                                                                                                                 | Meaning / first action                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Any DELIVERY_UNCERTAIN since the last resume                                                                                            | LINE may or may not have shown it. Ask the recipient; never re-send manually                                    |
| ≥ 3 FAILED deliveries within 60 min (since the last resume)                                                                             | Token, LINE outage or rejected payload. Worker error log, LINE status                                           |
| Hourly or daily sending limit reached                                                                                                   | Unexpected volume. Compare with appointments created; check for duplicates                                      |
| Beta cohort larger than 5                                                                                                               | Someone changed the cohort outside the Owner Console → P0                                                       |
| Monitor CRITICAL (quota discrepancy ≥ 3, unapproved sending worker, sends without approved worker, budget exceeded, uncertain/failures) | see the incident detail; do not broadcast from LINE OA Manager during the beta (it counts as unexplained usage) |

The first uncertain outcome stops the current batch at once: unstarted claims go back to the queue
with their retry keys (nothing is discarded; they expire if the stop lasts beyond their window).

## 5. Beta cohort (who receives PRODUCTION reminders)

- Owner Console → การแจ้งเตือน → "ผู้ร่วมทดลองที่รับแจ้งเตือนจริง". Visible once a PRODUCTION worker
  reports its approval label. Add/remove needs a recent LINE login; max 5; only approved (ACTIVE),
  LINE-verified accounts; every change is audited (`beta.cohort.added/removed`).
- No cohort = nothing is sent (`not-in-beta-cohort`). Approving someone's access does **not** add
  them. A removal takes effect before the next push (rechecked under lock).
- A **new approval label starts with an empty cohort** — re-add the participants after changing
  the label (renewing with the same label keeps them).

## 6. Starting, changing and ending production sending

- Start (owner approval phrase required):
  `-Step worker-production -Label internal-beta-1 -Until 2026-12-14 -MonthlyBudget 200 -SafetyReserve 30 -HourlyLimit 25 -DailyLimit 60 -Approval 'Approve production sending internal-beta-1 budget 200 until 2026-12-14' -Confirm production`
  Gates: phrase, promoted + verified release, config DISABLED, clock, `production-preflight --label`
  (EMERGENCY_STOP, nothing in flight, LINE remaining > reserve; cohort size and FLOW month usage
  reported). Delivery stays EMERGENCY_STOP. Then `-Step worker-verify`, then the owner adds the
  cohort, then resumes.
- Monthly budget: counted from FLOW's quota-month ledger — every message FLOW sent this month
  (including the stage 4 canary and any monitor alerts) counts, whatever the label. A new approval
  with a lower budget never adds capacity.
- Change limits or extend: a new approval phrase with the new values (same step).
- End: `-Step worker-production-end`.
- Approval expiry: the worker refuses to start after `Until` (PM2 gives up after 10 restarts) and
  `production-window-closed` is recorded for due reminders. The monitor warns 48 h before.

## 7. Worker recovery

- Crash: PM2 restarts DISABLED/PRODUCTION workers (exponential back-off, max 10; rehearsed
  2026-12-04). A canary never restarts.
- Reboot: the SYSTEM PM2 daemon resurrects `dump.pm2`. The worker is in it only after
  `-Step worker-persist -Approval 'Approve worker persistence'`. **Every deploy** stops the worker
  and its `persist` saves without it → run `worker-persist` again after `worker-start` /
  `worker-production`. Doctor `worker.persistence` shows the state; the monitor raises a WARNING
  when the worker is missing or its heartbeat is stale.
- Restart only with `-Step worker-start` (DISABLED) or `worker-production`.

## 8. Incidents and beta findings

Record every P0/P1 in `docs/EP05-PROGRESS.md` (beta section): ID (`BETA-nn`), time, priority,
symptom (no personal content), containment, cause, fix commit/release, verification, owner
decision. Monitor incidents are already stored (Owner Console card, `monitor_incidents`); copy the
incident id into the entry. P2/P3 go to the same list with status "batched".

## 9. Quota exhaustion

LINE monthly limit, FLOW budget or reserve reached → reminders QUOTA_BLOCKED (not sent, not late).
Tell participants; options: wait for the 1st of the month, lower usage, or an explicit owner
decision about a paid plan (none is introduced by EP05).

## 10. LINE outage or token problem

Timeouts keep the retry key and back off the batch; definitive rejections become FAILED; ≥ 3
within an hour trip the breaker. Check `https://api.line.me` health from the server; never re-send
by hand.

## 11. Deployment and rollback

- Deploy (after owner approval `Approve beta release deploy`): backup + verify + restore-drill,
  then `-Step identity,migrate,control-init,start,verify,promote,persist,worker-start,worker-verify`
  (`migrate` applies `20261204090000_ep05_beta_safety`, additive, with its own pre-migration backup).
- Release rollback: `scripts\flow-rollback.ps1 -Mode release -Confirm production -To <previous release>`
  then `-Step worker-start,worker-verify` (DISABLED). Previous: `20261203-223608-flow-a8bc4eb` —
  it runs unchanged on the migrated database (the three new tables are simply unused); the
  migration itself is not rolled back.
- Rich Menu → EP03: `rich-menu.js set-default richmenu-961bb231bfc1262c1952a3b1c3f91874 --execute --confirm=richmenu-961bb231bfc1262c1952a3b1c3f91874`.
- Database: restore only into `pdabliss_flow_restore` (drill); a production restore is an owner
  decision with the delivery control at EMERGENCY_STOP.
- Rehearsal processes (`flow-reh-*`) must be stopped (`-Target rehearsal -Step worker-stop,stop`)
  before a production `persist` / `worker-persist`, otherwise the gate refuses to save them into the
  shared list (observed 2026-12-04).
- Monitor task removal: `scripts\flow-monitor-task.ps1 -Unregister` (only that task).

## 12. Backups

Nightly 03:15 (SYSTEM task, FLOW only), retention 14 daily + 8 weekly, `D:\S2A_BACKUP\PDA_BLISS_FLOW`.
Before every deploy: `node scripts/flow-backup.mjs backup --target production --kind manual`, then
`verify` and `restore-drill`. The monitor warns on a failed run or a backup older than 26 h.
**No offsite copy yet** — see `docs/EP05-INTERNAL-BETA.md` §8.
