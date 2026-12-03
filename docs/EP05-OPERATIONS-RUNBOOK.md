# EP05 — Operations Runbook (internal beta and production sending)

All commands run on S2A-SERVER from Windows PowerShell 5.1 by the agent (or an operator), never by
beta participants. Paths: repository `D:\S2A_PROJECT\pdabliss_flow`, FLOW root
`D:\S2A_PROJECT\PDA_BLISS_FLOW`, evidence `...\PDA_BLISS_FLOW\shared\evidence`, journal
`...\PDA_BLISS_FLOW\deploys.log` + the deployment journal, logs `...\PDA_BLISS_FLOW\logs`.

```
$D   = 'D:\S2A_PROJECT\pdabliss_flow\scripts\flow-deploy.ps1'
$REL = (Get-Content D:\S2A_PROJECT\PDA_BLISS_FLOW\CURRENT_RELEASE.txt -TotalCount 1).Trim()
```

Never: `pm2 kill`, `pm2 update`, `pm2 resurrect`, `pm2 restart all`, `pm2 delete all`; never touch
other PM2 applications, `pm2.pid`, Cloudflare routes, MariaDB PUBLIC grants or other databases.

## 1. Daily check (agent, read-only, ~2 minutes)

1. Doctor: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-doctor.ps1 -Target production`
   → expect 29+ PASS, `worker.state` PASS, `time.offset` < 1 s, backup age < 26 h.
2. Status (from the release dir with the production env file, as `flow-deploy` does):
   `node apps/api/dist/cli/flow-admin.js production-status --label internal-beta-1 --hours 24`
   → control state; deliveries by status in the last 24 h; `uncertainTotal` 0; `inFlight` small;
   `discrepancy` (LINE used − FLOW committed) 0–1; `circuitBreakerTripsSince` 0; `sessionCost`
   within the budget.
3. Admin Center (owner, phone): worker card "ทำงาน · โหมด PRODUCTION", quota card, no warning.
4. Record one line in the beta log (`docs/EP05-PROGRESS.md`, beta section): date, sent, suppressed,
   expired, quota, incidents.

## 2. Emergency stop (any doubt → stop first)

- Owner (phone): Admin Center → การแจ้งเตือน → หยุดฉุกเฉิน.
- Server: `node apps/api/dist/cli/flow-admin.js emergency-stop --confirm` (audited, never resumes).
- Full containment (also takes the worker out of PRODUCTION):
  `powershell ... -File $D -Target production -Release $REL -Step worker-production-end -Confirm production`
  → EMERGENCY_STOP, worker restarted DISABLED.

EMERGENCY_STOP blocks every new LINE request, including retries; queued reminders past their
10-minute window expire and are never sent late.

## 3. Safe resume

Only the owner, from the Owner Console, after reading why it stopped (audit log / runbook entry):
การแจ้งเตือน → resume → tick the review box. Before resuming after a P0: fix released and
verified, or the cause proven harmless. After a circuit-breaker stop, also run §1.2 and explain the
spike (legitimate burst → consider a higher limit via a new approval; otherwise P0).

## 4. Circuit breakers (automatic EMERGENCY_STOP, audited `kind: circuit-breaker`)

| Trigger                               | Meaning / first action                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| Hourly or daily sending limit reached | Unexpected volume. Compare with appointments created; check for duplicates   |
| Any DELIVERY_UNCERTAIN in a tick      | LINE may or may not have shown it. Ask the recipient; never re-send manually |
| ≥ 3 FAILED deliveries in one tick     | Token, LINE outage or rejected payload. Check worker error log, LINE status  |

## 5. Starting, changing and ending production sending

- Start (owner approval phrase required):
  `-Step worker-production -Label internal-beta-1 -Until 2026-12-14 -MonthlyBudget 200 -SafetyReserve 30 -HourlyLimit 25 -DailyLimit 60 -Approval 'Approve production sending internal-beta-1 budget 200 until 2026-12-14' -Confirm production`
  Gates: phrase, promoted + verified release, config DISABLED, clock, `production-preflight`
  (EMERGENCY_STOP, nothing in flight, LINE remaining > reserve). Delivery stays EMERGENCY_STOP
  until the owner resumes. Then `-Step worker-verify`.
- Change limits or extend: a new approval phrase with the new values (same step).
- End: `-Step worker-production-end`.
- Approval expiry: the worker refuses to start after `Until` (PM2 gives up after 10 restarts) and
  `production-window-closed` is recorded for due reminders. Renew or end deliberately before.

## 6. Worker recovery

- Crash: PM2 restarts DISABLED/PRODUCTION workers (exponential back-off, max 10). A canary never
  restarts.
- Reboot: the SYSTEM PM2 daemon resurrects `dump.pm2`. The worker is in it only after
  `-Step worker-persist -Approval 'Approve worker persistence'`. **Every deploy** stops the worker
  and its `persist` saves without it → run `worker-persist` again after `worker-start` /
  `worker-production`. Doctor `worker.persistence` shows the state.
- Stale worker (Admin Center "สัญญาณล่าสุดจาก worker เก่าเกิน 90 วินาที"): doctor; check
  `flow-worker-error.log`; restart only with `-Step worker-start` (DISABLED) or `worker-production`.

## 7. Incidents and beta findings

Record every P0/P1 in `docs/EP05-PROGRESS.md` (beta section): ID (`BETA-nn`), time, priority,
symptom (no personal content), containment, cause, fix commit/release, verification, owner
decision. P2/P3 go to the same list with status "batched".

## 8. Quota exhaustion

LINE monthly limit, FLOW budget or reserve reached → reminders QUOTA_BLOCKED (not sent, not late).
Tell participants; options: wait for the 1st of the month, lower usage, or an explicit owner
decision about a paid plan (none is introduced by EP05).

## 9. LINE outage or token problem

Deliveries become RETRY_PENDING (same retry key) and then FAILED/EXPIRED; ≥ 3 failures trip the
breaker. Check `https://api.line.me` health from the server; never re-send by hand.

## 10. Rollback

- Release: `scripts\flow-rollback.ps1 -Mode release -Confirm production -To <previous release>`
  then `-Step worker-start,worker-verify` (DISABLED). Previous: `20261203-223608-flow-a8bc4eb`.
- Rich Menu → EP03: `rich-menu.js set-default richmenu-961bb231bfc1262c1952a3b1c3f91874 --execute --confirm=richmenu-961bb231bfc1262c1952a3b1c3f91874`.
- Database: restore only into `pdabliss_flow_restore` (drill); a production restore is an owner
  decision with the delivery control at EMERGENCY_STOP.

## 11. Backups

Nightly 03:15 (SYSTEM task, FLOW only), retention 14 daily + 8 weekly, `D:\S2A_BACKUP\PDA_BLISS_FLOW`.
Before every deploy: `node scripts/flow-backup.mjs backup --target production --kind manual`, then
`verify` and `restore-drill`. **No offsite copy yet** — see `docs/EP05-INTERNAL-BETA.md` §8.
