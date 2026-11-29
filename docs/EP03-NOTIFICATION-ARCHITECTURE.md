# EP03 notification architecture

EP02 calculates reminder instants (`reminder_rules.fireAt`, status `SCHEDULED`). EP03 turns
them into LINE pushes through a MariaDB-backed queue processed by `apps/worker`. No Redis,
broker or paid service is involved; the worker opens no port.

```
appointments ──(EP02 calc)──► reminder_rules (SCHEDULED, fireAt)
                                   │  materialize (≤ 26 h ahead, keyset pages)
                                   ▼
                        notification_deliveries  (one row per instant × destination)
                                   │  claim (PK lock, FOR UPDATE SKIP LOCKED, lease 60 s)
                                   ▼
          fresh send-time evaluation ─► outbound mode gate ─► quota reservation (row lock)
                                   │
                                   ▼
                  POST /v2/bot/message/push (X-Line-Retry-Key = delivery.retryKey)
                                   │
                ACCEPTED │ RETRY_PENDING │ FAILED │ QUOTA_BLOCKED │ DELIVERY_UNCERTAIN
```

## 1. Data model (migration `20261129090000_ep03_notifications`, additive)

| Table                     | Purpose                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| `notification_deliveries` | the queue and delivery history (no message payloads, no titles)                             |
| `notification_control`    | single row `global`: `RUNNING / PAUSED / EMERGENCY_STOP`, reason, actor, `quarantineBefore` |
| `line_quota_months`       | FLOW's monthly ledger: provider limit/usage/read time, reservations, commits                |
| `worker_heartbeats`       | one row per worker process: last beat, mode, tick timing, last error class, live-test caps  |
| `line_friends`            | LINE users identified by signed follow/unfollow events (masked in every API)                |

**Delivery identity.** `dedupeKey = SHA-256("v1|appointmentId|destinationId|fireAt")`,
`UNIQUE`. EP02 replaces reminder-rule rows on every edit, so the rule id is stored for
diagnostics but is not part of the identity. Consequences:

- an unrelated edit (title, notes) can never create a second delivery for the same instant;
- two rules that land on the same minute for the same destination produce one delivery
  (EP02 already marks same-kind duplicates `DUPLICATE`);
- rescheduling changes `fireAt` → a new identity; the old one is cancelled `superseded`.

`appointmentId` deliberately has no foreign key: delivery history must survive the
removal of an untouched generated occurrence. `destinationId` references
`line_destinations` (`RESTRICT`; destinations are never deleted).

## 2. Delivery states

| State                | Meaning                                                                                   | Terminal |
| -------------------- | ----------------------------------------------------------------------------------------- | -------- |
| `PENDING`            | queued, waiting for `nextAttemptAt` (= fireAt)                                            | no       |
| `CLAIMED`            | leased by one worker, not yet sent                                                        | no       |
| `SENDING`            | quota reserved, request about to be / being transmitted                                   | no       |
| `RETRY_PENDING`      | a transient failure; next attempt scheduled with the same retry key                       | no       |
| `ACCEPTED`           | LINE accepted (200, or 409 = the same retry key was already accepted). **Not "read".**    | yes      |
| `FAILED`             | definitive rejection (400/401/403) or retry budget spent without a possible send          | yes      |
| `SUPPRESSED`         | not sent by rule (paid, quarantine, outbound mode, permission, unfollowed, …)             | yes      |
| `CANCELLED`          | the instant no longer exists (appointment cancelled, rescheduled, destination removed)    | yes      |
| `EXPIRED`            | more than 10 minutes late — never sent late, never caught up                              | yes      |
| `QUOTA_BLOCKED`      | quota unknown, stale, exhausted, or group cost unknown                                    | yes      |
| `DELIVERY_UNCERTAIN` | a request may have reached LINE but the outcome could not be confirmed nor safely retried | yes      |

Every closed row carries a content-free `reasonCode` (see `DELIVERY_REASONS` in
`packages/shared/src/notifications.ts`).

## 3. Time semantics (unchanged from EP02, honoured exactly)

- Zone `Asia/Bangkok`; instants stored in UTC; all-day dates kept as local dates.
- `CALENDAR` rules are fixed local times (`dayOffset` 0 … −7 at `HH:mm`); `RELATIVE` rules are
  minutes before the anchor. All-day anchor: **08:00 local** (EP02 `ALL_DAY_ANCHOR`).
- Example: appointment 30 Nov 10:00 → previous day 06:00 = 29 Nov 06:00; same day 06:00 =
  30 Nov 06:00; one hour before = 30 Nov 09:00. Rescheduled to 13:00 → the two fixed ones are
  unchanged, the relative one moves to 12:00 (tests: `packages/shared/tests/ep03-notifications`,
  API scenario "rescheduling keeps fixed-time reminders…").
- A fixed time after a timed start is rejected (`after-start`), never reinterpreted.

## 4. Worker tick (bounded, idempotent, crash-safe)

1. **expire** — queued rows whose `expiresAt` (= fireAt + 10 min) passed → `EXPIRED`
   (reason `stale`, or `delivery-paused` / `emergency-stop` when that was why).
2. **recover leases** — `CLAIMED` past its lease → re-queued (nothing was sent). `SENDING` past
   its lease → the request may have been sent: charged conservatively, then retried with the
   same retry key while still timely (LINE answers 409 if it had accepted), otherwise
   `DELIVERY_UNCERTAIN`.
3. **materialize** — SCHEDULED rules with fireAt in `[now − 10 min, now + 26 h]`, keyset
   pages of 500 → `INSERT … skip duplicates`. Rows closed only as `bill-paid`, `superseded` or
   `destination-detached` that were never attempted are re-opened when the same identity is
   wanted again (e.g. a bill corrected from paid to unpaid).
4. **reconcile** (every 5 min) — queued rows re-evaluated without timing; anything no longer
   eligible is closed immediately so the owner sees it.
5. **dispatch** — claim ≤ batch rows; per row: fresh evaluation → mode gate → cost → quota
   reservation → final control check → one HTTP attempt → record outcome.

The poll interval (default 15 s) is a sleep, never a busy loop; repeated failures (database
down) back off exponentially up to 5 minutes. Recurring series are extended every 15 minutes
by the worker (same `SeriesService.extendAll` the API uses).

### Synchronous reconciliation

Inside the same database transaction as the domain change:

- appointment update / cancel / payment change → `reconcileAppointmentDeliveries`
  (cancels superseded instants, suppresses paid ones);
- account suspend / revoke → queued private deliveries `SUPPRESSED recipient-inactive`
  (never revived on reinstatement or reactivation);
- group reject / unlink / disable / bot left → queued deliveries to it suppressed.

Series-wide edits rely on the worker's reconcile pass and the authoritative send-time check.

## 5. Send-time eligibility (fresh reads, `notifications/evaluate.ts`)

In order; the first failure is recorded:

1. appointment exists (`appointment-missing` → CANCELLED);
2. not EP02 synthetic data: appointment / series created before `quarantineBefore`
   (`synthetic-quarantine`);
3. a SCHEDULED rule still fires at exactly this instant (else `appointment-cancelled`,
   `bill-paid` or `superseded`);
4. the destination is still attached to the appointment (`destination-detached`);
5. shared `reminderEligibility()` (EP02 contract): cancelled, paid, due window (`not-due` is
   released, `stale` expires), workspace active, creator active and a member, destination
   active, private recipient active and allowed to see the appointment;
6. group destinations: same workspace, the creator is still workspace ADMIN or holds a grant,
   FULL content only for WORKSPACE-visible appointments (`private-content-to-group`);
7. private destinations: the recipient has not blocked Sally (`recipient-unfollowed`).

Then: control state (`PAUSED` / `EMERGENCY_STOP` → claim released, nothing sent), outbound
mode, live-test allow-list / window / cap, billable cost, quota reservation, and **one more
control check immediately before transmission**.

## 6. Idempotency — guarantees and limits

- One logical delivery per identity (unique key); one worker per row (PK lock + conditional
  update; tested with two independent connection pools on real MariaDB).
- One `X-Line-Retry-Key` per delivery, generated once and reused for every retry and after a
  crash. LINE de-duplicates retries for 24 h; FLOW never retries a key older than 23 h and
  never retries after the 10-minute window.
- **Not guaranteed (provider limitation):** exactly-once _display_. A 200/409 means the platform
  accepted the request. If a worker dies after sending and the reminder becomes stale before a
  retry, the row is `DELIVERY_UNCERTAIN` and is never resent.

## 7. Quota (see also EP03-LINE-INTEGRATION.md §4)

Billable cost: 1 per private chat; a group is counted per member (fresh
`members/count`, which excludes the bot). Reservation happens in a transaction that first
row-locks `line_quota_months` (MariaDB snapshot isolation requires the lock to be the first
read), so concurrent workers cannot oversubscribe:

`available = providerLimit − providerUsed − committedSinceRead − reserved − safetyReserve`

Unknown or stale (> 15 min) provider data, an exhausted month, a LINE "monthly limit" 429 or an
unknown group size all block billable dispatch (fail closed). There is no automatic upgrade.

## 8. Outbound modes

| Mode         | Behaviour                                                                                                                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DISABLED`   | default. Due deliveries are closed `SUPPRESSED outbound-disabled`. No push client exists.                                                                                                                                           |
| `DRY_RUN`    | full evaluation + Flex build + validation, closed `SUPPRESSED dry-run` with template and cost. No push client.                                                                                                                      |
| `LIVE_TEST`  | requires `FLOW_LIVE_TEST_APPROVED=owner-approved`, a session label, 1–5 approved destination ids, a cap (default 5, max 20 estimated billable recipients for the whole session) and a window ≤ 12 h. Everything else is suppressed. |
| `PRODUCTION` | contract only — the worker refuses to start with it in EP03 (EP05 release gate).                                                                                                                                                    |

The read-only `/api/v1/admin/notifications/plan` endpoint runs the same evaluation for the
next 1–72 hours without changing anything (dry-run plan).
