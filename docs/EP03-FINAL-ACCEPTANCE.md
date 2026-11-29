# EP03 final acceptance register

**Verdict: EP03 — LOCAL PASS / REAL LINE DELIVERY VERIFIED / REMAINING ACCEPTANCE PARTIAL —
CHECKPOINT** (closed 2026-11-29 by owner decision; EP04 needs separate authorization).

Evidence classes are kept separate and never merged:

- **VERIFIED** — independently confirmed from FLOW's database, worker / API logs or a LINE API
  response, and consistent with the owner's observation.
- **OWNER-REPORTED** — the owner's statement only; backend evidence absent or contradictory.
- **AUTO** — automated / real-MariaDB / browser tests (never counted as real-device evidence).

## 1. Session facts (guarded temporary session, 29 Nov 2026)

| Item                      | Value                                                                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approvals                 | public temporary exposure; LIVE_TEST to the owner's private Sally chat only, cap 3, 2 h window; webhook ON temporarily; rich menu upload only (not default)            |
| Session                   | quick tunnel 20:39–21:15 (Bangkok); API on `pdabliss_flow_dev`; tunnel host recorded only in the local run log                                                         |
| Outbound                  | DRY_RUN tick (20:54:15) → LIVE_TEST worker (20:54:16) → restarted (20:55:29) → DISABLED (21:06) → stopped                                                              |
| LINE usage                | **0/300 before, 1/300 after** (LINE quota API); FLOW ledger: 1 accepted, cost 1, 0 reserved                                                                            |
| Delivery control at close | **EMERGENCY_STOP** (left in place deliberately; resuming needs a reviewed owner action)                                                                                |
| Shutdown                  | worker, gateway, API and tunnel stopped by recorded PID; ports 6767–6769 free; no cloudflared; MariaDB running; unrelated processes untouched; tunnel host answers 530 |

### Delivery timeline (worker clock) and the 20:54 / 20:55 question

| Event                                                              | Worker clock (UTC+7)                          |
| ------------------------------------------------------------------ | --------------------------------------------- |
| Appointment "EP03 ทดสอบ Sally" created                             | 20:53:12 (start 21:00, reminder 5 min before) |
| DRY_RUN: 1 delivery materialized, 0 ineligible                     | 20:54:15                                      |
| Reminder instant (`fireAt`)                                        | 20:55:00                                      |
| Claimed / first attempt                                            | 20:55:01.972                                  |
| LINE HTTP 200 (`ACCEPTED`, template `urgent`, request id recorded) | 20:55:02.227                                  |

The owner's iPhone showed **20:54**. Evidence: this workstation's clock is **+30.1 s ahead** of
true time, measured against two independent sources (LINE API `Date` header: +30.2 to +30.9 s;
Cloudflare trace timestamp: +30.1 s), and Windows Time reports _Leap Indicator 3 (not
synchronized), Source: Local CMOS Clock_. So the push left at ≈ **20:54:32 real time**, which
matches the phone. Consequence: reminders on this workstation fire ~30 s early. Recorded as an
EP04/EP05 reliability gate. The workstation clock was not changed.

## 2. Real-LINE register (EP03)

| #   | Scenario                                                                                   | Status                                 | Evidence                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L01 | Open FLOW through LINE during the session                                                  | **VERIFIED**                           | owner; API log: authenticated app requests via the tunnel                                                                                                                                                                                          |
| L02 | Create a synthetic EP03 appointment, private destination                                   | **VERIFIED**                           | DB row 20:53:12, destination = owner's private chat (FULL)                                                                                                                                                                                         |
| L03 | Dry run lists exactly that delivery                                                        | **VERIFIED**                           | worker log: `materialized 1, reconciled 0` in DRY_RUN                                                                                                                                                                                              |
| L04 | Sally Flex received on iPhone, urgent template, avatar, title, date, time, countdown, once | **VERIFIED**                           | owner observation + DB: 1 `ACCEPTED` row, `templateId urgent`, HTTP 200, attempts 1                                                                                                                                                                |
| L05 | Provider acceptance and quota before / after                                               | **VERIFIED**                           | LINE quota API 0 → 1; FLOW ledger committed 1                                                                                                                                                                                                      |
| L06 | Deep link opened the appointment                                                           | **VERIFIED**                           | owner + API log: appointment detail requested at 20:55:48                                                                                                                                                                                          |
| L07 | No duplicate after worker restart                                                          | **VERIFIED**                           | hard restart at 20:55:29; 99 further ticks; still 1 delivery, LINE usage 1                                                                                                                                                                         |
| L08 | Cancelled appointment suppressed                                                           | **NOT VERIFIED** (owner-reported pass) | the only cancellation (20:58:02) happened _after_ that appointment's reminder had been sent; no pending reminder was suppressed. AUTO evidence only                                                                                                |
| L09 | Paid bill suppressed                                                                       | **NOT VERIFIED** (owner-reported pass) | no bill exists in the database. AUTO evidence only                                                                                                                                                                                                 |
| L10 | Pause / resume / emergency stop                                                            | **PARTIAL**                            | audited: paused 20:58:58, resumed 20:59:14, emergency stop 20:59:19 (one earlier request rejected HTTP 400). The **acknowledged resume after emergency stop never reached the server**; AUTO + BROWSER cover it                                    |
| L11 | Group delivery to an approved test group                                                   | **DEFERRED**                           | needs a separate approved group and participants                                                                                                                                                                                                   |
| L12 | Rich menu six routes on iPhone                                                             | **DEFERRED**                           | menu uploaded, not activated (§3)                                                                                                                                                                                                                  |
| L13 | Follow / unfollow events                                                                   | **NOT VERIFIED** (owner-reported pass) | 0 webhook events recorded; no LINE webhook request reached the API during the block/unblock window. A later LINE "test webhook endpoint" call (21:06) **did** reach the API with HTTP 200, so the path works; the owner's events were not received |
| —   | Webhook endpoint verification                                                              | **VERIFIED**                           | owner "Verify: success" + LINE test-endpoint API `success: true, 200` reaching FLOW                                                                                                                                                                |
| —   | No unauthorized destination, no EP02 dispatch, no unexpected message                       | **VERIFIED**                           | 1 delivery in total, allow-listed destination only; 0 deliveries for EP02-era appointments; 0 SCHEDULED EP02 rules                                                                                                                                 |

## 3. Rich menu

Uploaded with the authorized `create` command (spec hash `d95cbcc832aa`):
`richmenu-961bb231bfc1262c1952a3b1c3f91874`, image upload HTTP 200. Read back from LINE: 2500 ×
1686, six URI areas with the expected bounds and `https://liff.line.me/2012804685-QPWPdFGL/…`
links (today, appointments/new, calendar, groups, history, settings); stored image SHA-256
`459a9423…f6ee` identical to the uploaded candidate. **Not default** (default rich menu: none).
Visual approval of the candidate artwork and activation remain **pending**.

## 4. LINE console restoration — owner-confirmed (29 Nov 2026, after 21:16)

| Setting            | State                        | Evidence                                                                |
| ------------------ | ---------------------------- | ----------------------------------------------------------------------- |
| LIFF Endpoint URL  | `https://flow.pdabliss.com/` | **owner-confirmed** (not readable through the Messaging API)            |
| Use webhook        | OFF                          | **owner-confirmed** and verified: LINE API reports `active: false`      |
| Rich menu          | uploaded, not default        | owner-confirmed and verified: one menu, default rich menu none (404)    |
| LINE Login channel | stays _Developing_           | **owner-confirmed** (not published; no tester or developer roles added) |

Final state check after confirmation (read-only): LINE usage **1 / 300**; delivery control
**EMERGENCY_STOP**; deliveries in the dev database: 1 (ACCEPTED); no worker heartbeat in the
last 90 s; no listener on 6767–6769, no cloudflared, no FLOW node process; MariaDB running.
Outbound delivery stays disabled (no worker running; default mode DISABLED).

## 5. Carried forward (not verified on real LINE)

- **AUTH01 second account — DEFERRED to the controlled production pilot.** The second LINE
  account received `400 — "This channel is now developing status. User need to have developer
role."` This is the LINE Login channel's access restriction while in _Developing_ status, not
  a FLOW defect. Owner decision: no tester accounts, no developer roles, no publishing, no
  credential changes, no authentication bypass. Dependent cases: invitation redemption and
  replay, multi-user privacy, member colours seen by another member, real-account suspension /
  revocation / reactivation, session restoration, logout and re-login.
- EP02 real-LINE items: whole-series editing, recurring cancellation, bill paid → unpaid.
- EP03: L08, L09, L10 (acknowledged resume), L11, L12, L13.

Deferral of real-user testing is **not** a waiver of security requirements: EP04 must re-verify
multi-user authorization and privacy with automated and independent checks.
