# EP03 worker operations

## Start / stop (development workstation)

```powershell
npm.cmd run build                                  # shared → api → worker → web
node apps/worker/dist/index.js                     # runs until Ctrl+C (SIGINT) / SIGTERM
node apps/worker/dist/index.js --once              # one tick, then exit (smoke test)
```

The worker reads the same external secret file as the API (`%USERPROFILE%\.pdabliss\flow\dev.env`,
never inside the repository). Process environment variables override the file. It connects
only to `pdabliss_flow_dev` (or `pdabliss_flow_test` with `NODE_ENV=test` +
`FLOW_DB_PURPOSE=test`) and refuses to start on anything else. It opens **no** port.

| Variable                      | Default    | Notes                                                                    |
| ----------------------------- | ---------- | ------------------------------------------------------------------------ |
| `FLOW_OUTBOUND_MODE`          | `DISABLED` | `DISABLED`, `DRY_RUN`, `LIVE_TEST`; `PRODUCTION` is refused in EP03      |
| `FLOW_WORKER_POLL_MS`         | 15000      | 2000 … 300000; sleep between ticks                                       |
| `FLOW_WORKER_BATCH`           | 20         | 1 … 100 deliveries claimed per tick                                      |
| `FLOW_FLEX_ASSET_BASE_URL`    | —          | https origin serving `/line/sally-avatar.png`; absent → text-only header |
| `FLOW_LIVE_TEST_APPROVED`     | —          | must be exactly `owner-approved`                                         |
| `FLOW_LIVE_TEST_SESSION`      | —          | `[a-z0-9-]{3,40}`, recorded on every delivery of the session             |
| `FLOW_LIVE_TEST_DESTINATIONS` | —          | 1–5 FLOW destination UUIDs (never LINE ids)                              |
| `FLOW_LIVE_TEST_CAP`          | 5          | 1 … 20 estimated billable recipients for the whole session               |
| `FLOW_LIVE_TEST_UNTIL`        | —          | ISO instant, future, at most 12 h ahead                                  |

Invalid configuration → exit code 2 with the variable names (never values). Database not
reachable → exit code 1.

## Graceful shutdown

On SIGINT / SIGTERM / SIGBREAK the loop stops claiming, unstarted claims are handed back
immediately, an in-flight push is awaited and recorded, the heartbeat is marked stopped and
the pool is closed. If the process is killed hard, leases expire after 60 s and the next
worker recovers them (§ lease recovery in the architecture document).

## Health

- `/admin/health` and `/admin/notifications`: worker **running** only when a heartbeat is newer
  than 90 s; **stale** up to 15 min; otherwise **not running**. A configured but stopped worker
  is never reported healthy.
- Heartbeat fields: start time, ticks, last tick time and duration, last reconcile, last
  successful LINE request, last error class (no messages, no stack traces), live-test caps.
- Logs are single-line JSON: tick counters, error class names, worker id. They never include
  tokens, LINE ids, titles, notes or message bodies.

## Pause / resume / emergency stop

Owner only, at `/admin/notifications`, with a reason and a recent LINE login (15 min); each
change is audited (`notifications.paused | resumed | emergency_stop`, previous and new state).

- **Pause** — no new claims; queued rows stay queued; anything that passes its 10-minute
  window while paused becomes `EXPIRED (delivery-paused)`.
- **Resume** — normal operation; stale or cancelled rows are never sent; no catch-up flood.
- **Emergency stop** — persisted immediately; the worker checks it before every claim and
  again right before each push, so a claimed row is released without sending. A request
  already transmitted to LINE cannot be recalled. Resuming requires an explicit "reviewed"
  confirmation.
- The control affects FLOW deliveries only (no process is killed).

## Quota refresh

In `LIVE_TEST` the worker reads quota and consumption every 5 minutes (read-only API) into
`line_quota_months`. Billable dispatch is blocked when that read is missing or older than
15 minutes.

## Troubleshooting

| Symptom                                      | Check                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------- |
| Health says "not running"                    | is the process up? database reachable? see the last JSON log lines        |
| Deliveries `QUOTA_BLOCKED quota-unavailable` | worker not in LIVE_TEST, token missing, or LINE quota API unreachable     |
| `SUPPRESSED not-in-allow-list`               | destination id not in `FLOW_LIVE_TEST_DESTINATIONS`                       |
| `SUPPRESSED synthetic-quarantine`            | appointment / series created before the EP03 quarantine instant           |
| `EXPIRED`                                    | worker was down, paused or stopped past fireAt + 10 min (by design)       |
| `DELIVERY_UNCERTAIN`                         | timeout / crash after transmission and no safe retry; check LINE manually |
