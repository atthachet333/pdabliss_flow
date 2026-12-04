# EP05 — Controlled LINE activation checklist (owner)

State on 2026-12-03 18:31: passive production deployment verified; Platform Owner bootstrapped
and administration accepted; **stages 1–6 complete** (stage 4 accepted by the owner; LINE Login published; Rich Menu active
2026-12-03 18:57). Owner mobile check of the six buttons pending. Each stage needs the
owner's explicit approval, given in chat with the exact phrase shown, and only after the previous
stage is verified.

Current safety state: outbound `DISABLED`, persistent control `EMERGENCY_STOP`, worker online in
`DISABLED` mode (no LINE client; not in PM2 startup persistence; canary session `owner-canary-1` spent), LINE webhook ON → `https://flow.pdabliss.com/api/line/webhook` (signed requests only;
unsigned → 401; FLOW never replies), Rich Menu `richmenu-961bb231…` active as Sally's default (six LIFF links), group delivery impossible (`allowGroupPush: false` in code),
unrestricted `PRODUCTION` mode refused in code. LINE Login **Published** (any LINE user can sign in;
new accounts are NEW/pending until the owner approves them). Real LINE messages sent: **1** (the approved stage 4
canary to the owner's own chat; LINE usage 1/300).

Production release: `20261203-175224-flow-9f7812e` (stage 4 canary tooling; promoted and persisted
2026-12-03 17:58). Previous releases kept for rollback: `20261202-200256-flow-98c8275`,
`20261201-225022-flow-0d54d5b`.

## Dependency order

| Stage | What                                            | Who                                                       | Approval phrase                                    | Sends LINE messages?                         |
| ----- | ----------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| 0     | Owner administration acceptance                 | done 2026-12-01 23:38                                     | —                                                  | no                                           |
| 1     | LINE Messaging credentials + release 98c8275    | done 2026-12-03 12:50                                     | given 2026-12-03                                   | no                                           |
| 2     | Webhook enabled in LINE Developers              | done 2026-12-03 12:57                                     | given 2026-12-03                                   | no (FLOW never replies)                      |
| 3     | Worker in DISABLED mode                         | done 2026-12-03 13:15                                     | given 2026-12-03                                   | no (no LINE client exists in this mode)      |
| 4     | Single private canary (LIVE_TEST)               | done 2026-12-03 18:30                                     | given 2026-12-03 (`owner-canary-1`, cap 1, 60 min) | **yes: exactly 1 sent, to the owner's chat** |
| 5     | LINE Login publication                          | done 2026-12-03 18:52                                     | given 2026-12-03                                   | no                                           |
| 6     | Rich Menu                                       | done 2026-12-03 18:57                                     | given 2026-12-03                                   | no                                           |
| —     | Group delivery, unrestricted PRODUCTION sending | not available in this release (code change + new episode) | —                                                  | —                                            |

## Stage 1 — LINE Messaging credentials (no activation effect) — DONE 2026-12-03

Result: both credentials stored (protected ACL), token valid for bot **Sally | PDA BLISS**
`@138zyggc` (quota 300/month, used 0), release `98c8275` deployed/verified (33/33), promoted and
persisted; unsigned webhook → 401 (local and public); LINE's own signed webhook test against
`https://flow.pdabliss.com/api/line/webhook` → 200 (secret matches; LINE configuration unchanged);
doctor 28 PASS; non-interference PASS. Rollback if ever needed (owner-approved):
`flow-deploy.ps1 -Target production -Release D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261201-225022-flow-0d54d5b -Step identity,start,verify,promote,persist -Confirm production`.
The original instructions follow for reference.

Owner, in LINE Developers → the **Messaging API** channel of the FLOW bot:

- Basic settings → **Channel secret** (32 hex characters).
- Messaging API tab → **Channel access token (long-lived)** → Issue (or copy the existing one).

Owner, in a normal PowerShell window on S2A-SERVER (any starting folder), one command per value;
each asks for the value with hidden input, checks its format and stores it only in the protected
production configuration file (never in chat, Git or logs):

```
powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-set-secret.ps1 -Target production -Name LINE_MESSAGING_CHANNEL_SECRET
powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-set-secret.ps1 -Target production -Name LINE_CHANNEL_ACCESS_TOKEN
```

(`LINE_BOT_USER_ID` is optional: the API resolves the bot identity from the access token.)

Agent then: doctor (`config.line-secrets` 2/2) → deploys release `98c8275` to production
(`identity, start, verify, promote, persist`; the API loads the credentials at start) →
`POST /api/line/webhook` without a LINE signature now answers **401** instead of 503 →
non-interference compare. Effect: webhook signature verification and read-only quota/profile
access become possible. FLOW still cannot send: no send/push/reply exists in the API.

## Stage 2 — Webhook (no outbound) — DONE 2026-12-03

Result: LINE reports endpoint `https://flow.pdabliss.com/api/line/webhook` **active**; owner's
Verify at 12:53:29 → FLOW 200 (LINE-signed). `webhook_events` holds only id, type, source type and
timestamps (no message text, no LINE ids); 0 events so far — the owner was already Sally's friend
(LINE profile check: 200), so no follow event was sent. Control EMERGENCY_STOP, 0 deliveries,
LINE consumption 0; doctor 28 PASS; non-interference PASS. Optional real-event check: send Sally
one message → FLOW records one `message` event (type only). Instructions follow for reference.

Owner, LINE Developers (developers.line.biz) → provider → the **Messaging API** channel of
**Sally | PDA BLISS** (`@138zyggc`) → **Messaging API** tab → _Webhook settings_:

1. **Webhook URL** → Edit → replace the old development address (`…trycloudflare.com/…`, inactive)
   with exactly `https://flow.pdabliss.com/api/line/webhook` → **Update**.
2. **Verify** → expected **Success** (already proven by LINE's own test API on 2026-12-03: 200).
3. **Use webhook** → **ON**.
4. Leave **Webhook redelivery** and **Error statistics aggregation** as they are. Leave the LINE
   Official Account Manager's auto-reply and greeting messages as they are: FLOW never replies to
   webhook events (any automatic reply comes from LINE's own settings, not from FLOW).
5. Optional: if you are not yet Sally's LINE friend, add her now (a stage 4 prerequisite); the
   follow event is then recorded. If you already are, do nothing.

Containment for this stage: **Use webhook → OFF** (FLOW then receives nothing; nothing else
changes).

Agent then (read-only): LINE endpoint configuration (URL + active), FLOW API log — webhook requests
answer 200, no 401/403/5xx; recorded `webhook_events` (types only — FLOW stores no message text);
friend registry; control still EMERGENCY_STOP, outbound DISABLED, 0 deliveries; doctor;
non-interference. Effect: FLOW records follow/unfollow/join events (friend status; group joins are
recorded PENDING and never authorised automatically). Note: the owner's private-chat destination
already exists (`ACTIVE`, created at LINE sign-in); the webhook adds friend status, which LINE
requires for any push to that chat.

## Stage 3 — Worker in DISABLED mode (no outbound) — DONE 2026-12-03

Result: gates passed (control EMERGENCY_STOP, configuration DISABLED, clock offset 0.028 s); `flow-worker`
online from `98c8275`, 0 restarts, clean environment, mode DISABLED, `liveTest: null`; worker-verify
10/10; heartbeat every 15 s (`lastProviderSuccessAt` null, no error class); the release's own Admin
health logic on the live heartbeat → `running`, `DISABLED`, `safeToDispatch: false`. In code the push
client exists only in LIVE_TEST (`worker-runtime.ts`); the token is not in the worker's PM2 env.
0 appointments, 0 reminder rules, 0 deliveries, 0 group destinations; LINE consumption 0.
`dump.pm2` byte-identical (worker not persisted); `pm2.pid` unchanged (32820); daemons untouched.
Doctor 28 PASS (`worker.state` now PASS for a verified DISABLED start); non-interference PASS.

Agent (after the approval phrase), on the promoted release:

```
powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-deploy.ps1 -Target production -Release D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261202-200256-flow-98c8275 -Step worker-start,worker-verify -Confirm production
```

Gates enforced by the step: control `EMERGENCY_STOP`, configuration `FLOW_OUTBOUND_MODE=DISABLED`,
clock offset < 1 s with W32Time running. The worker records due reminders as "not sent (outbound
disabled)" and writes a heartbeat (Admin → Health). Rehearsed 2026-12-02 on the rehearsal target:
started DISABLED, 3 ticks, 0 deliveries, graceful stop. The worker is not persisted in PM2's
startup list unless the owner approves that separately (`persist` refuses an online worker), so
after a server restart it stays stopped until started again.

Production on 2026-12-03 has 0 appointments and 0 reminder rules, so the worker will find nothing
due; deliveries stay 0. Agent verifies: `worker-verify` (online from this release, clean env,
mode DISABLED, start-up log, no errors, control EMERGENCY_STOP, api/gateway unaffected), heartbeats
in the database (mode DISABLED), LINE consumption unchanged (0), doctor, non-interference.
While the worker runs, API/gateway redeploys refuse to start (stop the worker first).

Containment (agent, or owner on the server console):

```n

## Stage 4 — Single private canary (the first real message) — DONE 2026-12-03

Result: approval `Approve stage 4: canary owner-canary-1 cap 1 window 60`. Tooling commit `9f7812e`
(strict per-session attempt cap in the database, `flow-admin canary-preflight/status`, gated
`worker-canary` / `worker-canary-watch` / `worker-canary-end`), rehearsed on the rehearsal target
(refusals R1–R7, no token so nothing could send), released as `20261203-175224-flow-9f7812e`
(verify 35/35, promoted, persisted; worker not persisted). Canary worker 18:00:07–18:30:27, window
to 18:59:47. Owner resumed at 18:25:07; the reminder (fire 18:30:00) was accepted by LINE at
18:30:02.49 (HTTP 200, attempt 1, no retry); the watcher applied the audited server-side emergency
stop at 18:30:03.99 and returned the worker to DISABLED. Ledger: 1 delivery in total, ACCEPTED, to
`b924c380-0225-450b-8a41-d96feb02541f` only; 0 other or group deliveries; quota month committed 1,
reserved 0; LINE usage 1/300. **Owner acceptance** (2026-12-03): message received at 18:30 in the
private chat; the Flex Message showed the correct title, date and time; its detail link opened the
correct appointment. Evidence: EP05-PROGRESS.md, "Stage 4 owner acceptance".

Plan as approved (kept for reference):

Why tooling is still needed: the worker's PM2 definition pins `FLOW_OUTBOUND_MODE=DISABLED`, and
the process environment overrides the protected configuration file, so no file edit can switch the
running worker to sending. A LIVE_TEST start exists only after a reviewed code change and a new
release — built **after** approval, so nothing that can send exists before it.

Approval phrase (example): `Approve stage 4: canary owner-canary-1 cap 1 window 60` — session label
`[a-z0-9-]{3,40}`, cap **1**, window in minutes (≤ 120) counted from the moment the canary worker
starts. Fixed by the approval: exactly one destination, the owner's own private chat (FLOW
destination `b924c380…541f`, PRIVATE_USER, ACTIVE; owner confirmed as Sally's friend by LINE);
never a group; code limits on top: `owner-approved:production:<session>`, cap ≤ 3, window ≤ 2 h,
PRODUCTION mode refused.

A. Build and rehearse (agent; cannot send):

1. Ecosystem: the worker's mode comes from the guarded launch value (`DISABLED` or `LIVE_TEST`);
   for LIVE_TEST the step passes only the non-secret canary values (`FLOW_LIVE_TEST_APPROVED`,
   `_SESSION`, `_DESTINATIONS` = one FLOW destination id, `_CAP`, `_UNTIL`). Allow-lists in
   `flow-lib.ps1` / `flow-pm2-list.mjs` extended for exactly these keys.
2. `flow-deploy.ps1 -Step worker-canary -Session … -Cap 1 -WindowMinutes …`: gates — control
   EMERGENCY_STOP at start, clock < 1 s, destination = the owner's private ACTIVE chat only, owner
   is a LINE friend (profile 200), quota remaining ≥ cap, worker not persisted. Plus
   `worker-canary-end` (stop LIVE_TEST worker, restart DISABLED). Unit tests for the env plumbing
   and every refusal.
3. Rehearsal target (no LINE token there): proves plumbing and refusals without any send.
4. New release: stop the DISABLED worker → deploy API/gateway (restart of a few seconds), verify,
   promote, persist → worker back to DISABLED → doctor, non-interference.

B. Canary run (about 30 minutes):

1. Agent: `worker-canary` → LIVE_TEST worker starts while control is still EMERGENCY_STOP (nothing
   can be sent); heartbeat shows LIVE_TEST, cap 1, end time.
2. Owner: open FLOW **from LINE** (a fresh sign-in; control changes need one within 15 minutes) →
   Admin → Notifications → control **RUNNING**.
3. Owner: create one appointment — neutral title (e.g. "FLOW canary"), private, start ≈ 20
   minutes ahead, **one** reminder "10 minutes before" (remove any default reminders), destination
   **แชตส่วนตัว (private chat)**.
4. The reminder fires; the worker sends one push to the owner's chat. Agent watches the delivery
   (SENDING → ACCEPTED), LINE consumption 0 → 1, worker logs.
5. Owner confirms receipt in LINE and that its link opens FLOW.
6. Agent immediately applies the audited server-side emergency stop (no web step needed), ends the
   canary (worker back to DISABLED), verifies: exactly 1 accepted delivery to `b924c380…541f`, no
   other deliveries, consumption 1, control EMERGENCY_STOP; journals the result.

Containment at any time (server console, no web access needed):

```

powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-rollback.ps1 -Mode contain -Confirm production

```
## Stage 5 — LINE Login publication — DONE 2026-12-03

Result: owner published the FLOW LINE Login channel (approval "Approve stage 5: publish LINE
Login"). Verified: public auth config `{"authConfigured":true,"liffId":"2012804685-QPWPdFGL"}`
(no secrets); health and all SPA routes 200; every protected API 401 without a session; sign-in
refuses a foreign origin (403) and an invalid token (401); a new LINE account is created `NEW`/USER
and only the owner's approval activates it and creates its private chat (code + 47 tests); the
owner account is unchanged (ACTIVE/OWNER); no new accounts yet; 0 API 5xx; control
EMERGENCY_STOP, worker DISABLED, LINE usage 1/300; doctor 29 PASS; non-interference PASS.
The channel's published status itself is not readable with FLOW's credentials: the owner's console
is the record; first real proof is a second LINE account reaching the pending-access screen.

Prepared plan (kept for reference):

What it changes: today only LINE Login channel admins/testers can sign in to FLOW (the owner can).
After publication any LINE user can sign in; an unknown user only reaches the pending-access screen
and sees nothing until the owner approves them in the Owner Console (EP02/EP04 tested). No LINE
message is sent by this stage. It must precede stage 6: Rich Menu buttons are LIFF links, which only
work for admins/testers while LINE Login is unpublished.

Owner (LINE Developers console):

1. Provider → the **LINE Login** channel that owns LIFF `2012804685-QPWPdFGL` → channel status
   **Developing → Published** → confirm. (LINE may not allow switching a published channel back to
   Developing; access then stays controlled by per-user approval in the Owner Console.)
2. Tell the agent it is done.

Agent (read-only, immediately after): public health and `/api/auth/config` 200 without secrets,
LIFF routes 200, API/gateway logs without 5xx, doctor, non-interference, journal. Optional owner
check: a second LINE account opens FLOW and lands on the pending-access screen.

Containment: in the Owner Console, leave new requests unapproved or suspend a user; no deployment
change is needed.

## Stage 6 — Rich Menu — DONE 2026-12-03

Result (approval "Approve stage 6: Rich Menu", existing EP03 artwork): pre-activation read from the
LINE API — default none (404), one menu `richmenu-961bb231bfc1262c1952a3b1c3f91874`
(`flow-main-v0`, 2500 × 1686, chat bar "เมนู FLOW"), image SHA-256 `459a9423…aef6ee` (= EP03),
six `uri` areas tiling the full image, each `https://liff.line.me/2012804685-QPWPdFGL/` + one of
`today`, `appointments/new`, `calendar`, `groups`, `history`, `settings`; no development, tunnel or
http URL. `set-default` at 18:57:01 → LINE 200; `GET /v2/bot/user/all/richmenu` = that id.
Rollback: `rich-menu.js clear-default --execute --confirm=clear` (there was no previous default).
Evidence: `shared\evidence\20261203-185642-rich-menu-pre-activation.json`,
`20261203-185707-rich-menu-post-activation.json`.

Owner mobile acceptance (pending): in Sally's chat, the menu "เมนู FLOW" shows the artwork; each
button opens FLOW in LINE on the matching page — วันนี้ → Today, เพิ่มนัดหมาย → new appointment
form, ปฏิทิน → Calendar, กลุ่มของฉัน → Groups, ประวัติ → History, ตั้งค่า → Settings.

Prepared plan (kept for reference):

Re-checked 2026-12-03 18:52 (read-only): still no default menu; one uploaded menu,
`richmenu-961bb231…`, 6 areas.

State (read-only `rich-menu.js inspect`, 2026-12-03 18:3x): the EP03 menu
`richmenu-961bb231bfc1262c1952a3b1c3f91874` (`flow-main-v0`, 2500 × 1686, chat bar "เมนู FLOW",
six areas) is uploaded on Sally's channel; there is **no default menu**, so no user sees it. Its
stored image was downloaded read-only and is byte-identical to the EP03 upload (SHA-256
`459a9423…aef6ee`): `D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\evidence\rich-menu-flow-main-v0.png`.
Panels: วันนี้ / เพิ่มนัดหมาย / ปฏิทิน (top), กลุ่มของฉัน / ประวัติ / ตั้งค่า (bottom), linking to
`https://liff.line.me/2012804685-QPWPdFGL/` + `today`, `appointments/new`, `calendar`, `groups`,
`history`, `settings`. Production `LINE_LIFF_ID` equals that LIFF id; all six routes return 200.

The approval covers: this exact artwork and labels (or the owner supplies a replacement image,
which then needs a validated new upload first) and making it the default menu for all of Sally's
friends. No LINE message is sent.

Agent, after approval: `rich-menu.js inspect` → `set-default richmenu-961bb231… --execute
--confirm=richmenu-961bb231…` → read back the default id and areas → doctor, journal.
Owner: open Sally's chat on a phone, tap each of the six buttons, confirm each opens the right FLOW
page. Rollback (immediate, no message sent): `rich-menu.js clear-default --execute --confirm=clear`
(there was no previous default).

## Stage 7 — Refined Sally release + Rich Menu V4 — DONE 2026-12-03

Release `20261203-223608-flow-a8bc4eb` deployed passively (API, gateway; worker DISABLED;
EMERGENCY_STOP unchanged; no message). Rich Menu V4 Sally Signature
`richmenu-461eef90d2d671571d441ab45e8d26fb` is the default; EP03 menu
`richmenu-961bb231bfc1262c1952a3b1c3f91874` kept for rollback. Evidence and rollback commands:
`docs/EP05-SALLY-PREMIUM.md` §12, `docs/EP05-PROGRESS.md` session 5.

## Revised acceptance strategy — controlled internal production beta (owner, 2026-12-03)

Remaining real-user acceptance moves into a 7-day internal beta (3–5 owner-selected participants,
real production, private chats only). Plan, limits, stop conditions and approvals:
`docs/EP05-INTERNAL-BETA.md`; operations: `docs/EP05-OPERATIONS-RUNBOOK.md`; independent review:
`docs/EP05-CODEX-REVIEW-HANDOVER.md`.

| Milestone                                            | Status (2026-12-04 12:35)                                                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| A. PRODUCTION READY FOR CONTROLLED INTERNAL BETA     | **TECHNICALLY READY** (2026-12-04 12:23) — re-audit CONDITIONAL GO; `20261204-111547-flow-a59e555` deployed, migration applied, monitor task + worker persistence active, EMERGENCY_STOP; awaiting cohort enrolment, risk acceptance and the sending approval (`EP05-BETA-ACTIVATION.md`) |
| B. INTERNAL BETA IN PROGRESS                         | NOT STARTED                                                                                                                  |
| C. EP05 FINAL ACCEPTANCE                             | NOT STARTED                                                                                                                  |

Closing-checklist items 3–7, 9, 10, 13 and the owner part of 2 are now **beta cases** (collected
from ordinary use, reported honestly as tested / not tested). Items 11 (permanent sending), 12
(worker recovery), 14 (emergency stop / resume) and 15 (backup) are **technical prerequisites**:
implemented and tested where code was needed, activation needs the approvals in
`EP05-INTERNAL-BETA.md` §9; offsite backup is still missing (accepted risk, not claimed as DR).
Item 8 (group pilot) stays outside the beta. Item 16 is the independent review.

## EP05 closing checklist (status 2026-12-03 22:47; nothing marked PASS without evidence)

| #   | Acceptance item                          | Status                    | Evidence / what is missing                                                                                                                       |
| --- | ---------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | LINE Login publication                   | PASS                      | Stage 5 (owner published; config, health, pending restrictions verified)                                                                         |
| 2   | Owner mobile acceptance                  | PARTIAL                   | Stage 4 receipt + deep link confirmed by the owner. Open: V4 six-button tap test; refined Flex never seen on a phone (needs an approved canary)   |
| 3   | Multi-user authentication                | NOT TESTED (production)   | Automated suites PASS; production has 1 user. Needs the multi-user pilot                                                                         |
| 4   | Invitation redemption                    | NOT TESTED (production)   | Automated suites PASS; 0 invitations in production                                                                                               |
| 5   | Private appointment isolation            | NOT TESTED (production)   | Permission-matrix + MariaDB suites PASS; needs ≥ 2 real accounts                                                                                 |
| 6   | Family / employee workspace behaviour    | NOT TESTED (production)   | Automated only; production has 1 PERSONAL workspace                                                                                              |
| 7   | Group destination authorization          | NOT TESTED (production)   | Automated only; 0 groups; group push disabled in code                                                                                            |
| 8   | Real group pilot                         | NOT STARTED               | Needs code change, release, group canary and owner approval (requirement 2)                                                                      |
| 9   | Recurring appointments                   | NOT TESTED (production)   | Automated (EP02 series) only                                                                                                                     |
| 10  | Bill reminders                           | NOT TESTED (production)   | Automated + 144-payload check of the deployed build; no real bill reminder sent                                                                  |
| 11  | Safe permanent worker activation         | NOT AUTHORIZED            | PRODUCTION mode refused in code (requirement 3); the single-message canary authorization has expired                                            |
| 12  | Automatic worker recovery after restart  | PARTIAL                   | 2026-12-04: worker persisted (DISABLED) + PM2 crash restart verified + monitor heartbeat alerting; **no real server reboot test** |
| 13  | Quota exhaustion and recovery            | NOT TESTED (production)   | Automated engine tests only; usage 1/300                                                                                                         |
| 14  | Emergency stop and safe resume           | PARTIAL                   | Stage 4: owner resume 18:25, server emergency stop 18:30 (v4). Standing RUNNING never exercised                                                  |
| 15  | Backup retention and offsite recovery    | PARTIAL                   | Nightly task + retention, verified backups, restore drills PASS. Offsite copy and recovery measurement not set up (EP04 R7)                       |
| 16  | Independent final production review      | PRE-BETA DONE             | Audit NO GO → remediation → re-audit **CONDITIONAL GO** (2026-12-04). Final acceptance review after the beta (milestone C) |
| 17  | Refined visual release + Rich Menu V4    | PASS                      | Stage 7                                                                                                                                          |

EP05 stays open until the owner decides each NOT TESTED / NOT DONE item (test, defer to a named
episode, or accept the risk).

## Closing backlog (non-blocking, from the re-audit)

- **REAUD-001 (P2):** make the automatic EMERGENCY_STOP and its audit one transaction (or reconcile
  an unaudited stop); MemoryStore + MariaDB failure injection. Until then a stop without a matching
  audit entry is reviewed as an incident before resume.
- **REAUD-002 (P2):** monitor LINE alerts — count recipient messages in a durable rolling window,
  reserve/settle per recipient, mark alerted only on a defined success. Alerts stay disabled.
- Offsite backup and a measured full recovery; a planned server-reboot test of PM2 resurrection.

## Remaining requirements after EP05 activation (not authorized; each needs its own decision)

1. **Multi-user pilot.** Choose 1–3 pilot users; each opens FLOW from the Rich Menu, requests
   access and is approved in the Owner Console (approval creates their private chat). Accept on
   real accounts: private appointments invisible to other users, pending users restricted, owner
   Administration Center views. Notifications for pilot users need either a bounded LIVE_TEST
   (≤ 2 approved destinations, cap ≤ 3, window ≤ 2 h) or permanent delivery (item 3).
2. **Group pilot.** Group sending is disabled in code (`allowGroupPush: false`); enabling it needs a
   code change, a new release and its own canary. Requires inviting Sally to a test group (join
   event → group destination), group permissions, and a cost decision (one group message counts
   once per member against the 300/month quota).
3. **Permanent production delivery.** `PRODUCTION` outbound mode is refused in code (worker config
   and engine). Needs: code change + release; monthly quota decision (free plan 300 messages; one
   reminder costs 1 per private chat, members per group) with alerting before exhaustion;
   delivery control RUNNING as the standing state; operational runbook (pause, emergency stop,
   quota exhaustion, LINE outage); owner approval of a final canary in that mode.
4. **Automatic worker recovery.** The worker is deliberately not in PM2 startup persistence: after
   a reboot or PM2 resurrect the API and gateway return but the worker does not (reminders are
   then not processed; Administration Center shows it stale). Needs: approval to persist the
   worker (DISABLED now, production mode later) via a guarded persist step, a heartbeat-stale
   alert, and a reboot drill.
5. **Final UX polish.** (a)–(c) DONE in release `a8bc4eb` (Administration Center links;
   template by actual lead time; reminder editor with remove control and past-time explanation —
   omitting past defaults automatically is still an owner decision); (d) Rich Menu labels —
   the owner approved V4 with "เพิ่มนัดหมาย" / "กลุ่มของฉัน"; (e) OPEN — `rich-menu.js` exits
   with a libuv assertion on Windows after a successful call (seen again at V4 set-default;
   LINE 200, verified by read-back) — set `process.exitCode` instead of exiting while fetch
   handles close.

## Optional shared-infrastructure items (not required for FLOW)

- HSTS on the Cloudflare zone `pdabliss.com` (affects every site in the zone).
- Removal of the inert PM2 daemon 32820 and correction of `pm2.pid` (EP05-PM2-DAEMON.md §3).
```
