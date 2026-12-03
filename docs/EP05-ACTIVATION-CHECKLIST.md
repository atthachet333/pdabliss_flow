# EP05 — Controlled LINE activation checklist (owner)

State on 2026-12-03 12:57: passive production deployment verified; Platform Owner bootstrapped
and administration accepted; **stages 1 and 2 complete**. Stages 3–6 not started. Each stage needs the
owner's explicit approval, given in chat with the exact phrase shown, and only after the previous
stage is verified.

Current safety state: outbound `DISABLED`, persistent control `EMERGENCY_STOP`, worker not
registered, LINE webhook ON → `https://flow.pdabliss.com/api/line/webhook` (signed requests only;
unsigned → 401; FLOW never replies), LINE Login unpublished, no Rich Menu, group delivery impossible (`allowGroupPush: false` in code),
unrestricted `PRODUCTION` mode refused in code. Real LINE messages sent: 0.

Production release: `20261202-200256-flow-98c8275` (worker fixes; promoted and persisted
2026-12-03 12:48). Previous release kept for rollback: `20261201-225022-flow-0d54d5b`.

## Dependency order

| Stage | What                                            | Who                                                       | Approval phrase                                                  | Sends LINE messages?                         |
| ----- | ----------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| 0     | Owner administration acceptance                 | done 2026-12-01 23:38                                     | —                                                                | no                                           |
| 1     | LINE Messaging credentials + release 98c8275    | done 2026-12-03 12:50                                     | given 2026-12-03                                                 | no                                           |
| 2     | Webhook enabled in LINE Developers              | done 2026-12-03 12:57                                     | given 2026-12-03                                                 | no (FLOW never replies)                      |
| 3     | Worker in DISABLED mode                         | agent                                                     | `Approve stage 3: worker DISABLED`                               | no (no LINE client exists in this mode)      |
| 4     | Bounded canary (LIVE_TEST)                      | owner (Owner Console) + agent                             | `Approve stage 4: canary <session> cap <1-3> until <time ≤ 2 h>` | **yes, at most 1–3 to the owner's own chat** |
| 5     | LINE Login publication                          | owner (console)                                           | `Approve stage 5: publish LINE Login`                            | no                                           |
| 6     | Rich Menu                                       | owner (console)                                           | `Approve stage 6: Rich Menu`                                     | no                                           |
| —     | Group delivery, unrestricted PRODUCTION sending | not available in this release (code change + new episode) | —                                                                | —                                            |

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

## Stage 3 — Worker in DISABLED mode (no outbound)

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

## Stage 4 — Bounded canary (the first real messages)

Prerequisites: stages 1–3 verified; the owner has added the FLOW bot as a LINE friend (its private
chat destination is ACTIVE); owner chooses a session label (`[a-z0-9-]{3,40}`), a cap of 1–3 and an
end time at most 2 hours ahead. Code limits (enforced at start, cannot be raised by config):
LIVE_TEST only, approval `owner-approved:production:<session>`, at most 2 private ACTIVE
destinations that exist in production, never a group, cap ≤ 3, window ≤ 2 h; unrestricted
PRODUCTION mode is refused.

Sequence:

1. Agent prepares and rehearses the guarded canary step (not built yet — deliberately, so no
   tooling exists that can send before approval), shows the exact destination (the owner's own
   private chat, masked), cap and window.
2. Owner opens FLOW from LINE (a fresh LINE sign-in is required: changing the delivery control
   needs a LINE login within the last 15 minutes) → Admin → Notifications → set control to
   **RUNNING** for the window.
3. Agent starts the canary worker, watches each send (cap enforced by the worker), stops it at the
   cap or the end time.
4. Owner sets the control back to **EMERGENCY_STOP** (or PAUSED); agent verifies, returns the
   worker to DISABLED or stops it, and journals every delivery outcome.

Containment at any time (server console, no web access needed):

```

powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-rollback.ps1 -Mode contain -Confirm production

```

## Stage 5 — LINE Login publication

Owner, LINE Developers → the **LINE Login** channel → channel status **Developing → Published**.
Until then only channel admins/testers can sign in (the owner already can). Publish only when
other users should be able to request access; access is still approved per user in the Owner
Console.

## Stage 6 — Rich Menu

Owner, LINE Official Account Manager (or Messaging API): create the Rich Menu with links of the
form `https://liff.line.me/2012804685-QPWPdFGL/<route>` for the FLOW routes `today`, `calendar`,
`appointments/new`, `groups`, `history`, `settings`. Agent verifies each deep link resolves to the
production app (all routes are already served and checked).

## Optional shared-infrastructure items (not required for FLOW)

- HSTS on the Cloudflare zone `pdabliss.com` (affects every site in the zone).
- Removal of the inert PM2 daemon 32820 and correction of `pm2.pid` (EP05-PM2-DAEMON.md §3).
```
