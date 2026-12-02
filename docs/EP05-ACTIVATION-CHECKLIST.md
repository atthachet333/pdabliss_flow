# EP05 — Controlled LINE activation checklist (owner)

State on 2026-12-02: passive production deployment verified; Platform Owner bootstrapped and
administration accepted. **Nothing below has been started.** Each stage needs the owner's explicit
approval, given in chat with the exact phrase shown, and only after the previous stage is verified.

Current safety state: outbound `DISABLED`, persistent control `EMERGENCY_STOP`, worker not
registered, webhook unconfigured (answers 503), LINE Login unpublished, no Rich Menu, group
delivery impossible (`allowGroupPush: false` in code), unrestricted `PRODUCTION` mode refused in
code. Real LINE messages sent: 0.

Production release: `20261201-225022-flow-0d54d5b`. The next release
`20261202-200256-flow-98c8275` (pushed commit `98c8275`) adds the worker fixes (PM2 entry, guarded
start) and is rehearsed; it is deployed to production as part of stage 1 (API/gateway restart of a
few seconds, full verify, promote, persist).

## Dependency order

| Stage | What                                            | Who                                                       | Approval phrase                                                  | Sends LINE messages?                         |
| ----- | ----------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| 0     | Owner administration acceptance                 | done 2026-12-01 23:38                                     | —                                                                | no                                           |
| 1     | LINE Messaging credentials + release 98c8275    | owner (masked input) + agent                              | `Approve stage 1: LINE credentials`                              | no                                           |
| 2     | Webhook enabled in LINE Developers              | owner (console) + agent verify                            | `Approve stage 2: webhook`                                       | no (FLOW never replies)                      |
| 3     | Worker in DISABLED mode                         | agent                                                     | `Approve stage 3: worker DISABLED`                               | no (no LINE client exists in this mode)      |
| 4     | Bounded canary (LIVE_TEST)                      | owner (Owner Console) + agent                             | `Approve stage 4: canary <session> cap <1-3> until <time ≤ 2 h>` | **yes, at most 1–3 to the owner's own chat** |
| 5     | LINE Login publication                          | owner (console)                                           | `Approve stage 5: publish LINE Login`                            | no                                           |
| 6     | Rich Menu                                       | owner (console)                                           | `Approve stage 6: Rich Menu`                                     | no                                           |
| —     | Group delivery, unrestricted PRODUCTION sending | not available in this release (code change + new episode) | —                                                                | —                                            |

## Stage 1 — LINE Messaging credentials (no activation effect)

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

## Stage 2 — Webhook (no outbound)

Owner, LINE Developers → Messaging API tab:

1. **Webhook URL**: `https://flow.pdabliss.com/api/line/webhook` → **Verify** (expected: Success).
2. **Use webhook**: ON.
3. Leave the LINE Official Account's own auto-reply/greeting settings as they are now; FLOW never
   replies to webhook events (those messages, if any, come from LINE, not from FLOW).

Agent then: confirms `webhook_events` are recorded with 200 responses and the bot destination check
passes, no errors, control still EMERGENCY_STOP. Effect: FLOW records follow/unfollow/join events
(friend status, private-chat destinations become ACTIVE) — prerequisite for any delivery.

## Stage 3 — Worker in DISABLED mode (no outbound)

Agent (after the approval phrase), on the promoted release:

```
powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-deploy.ps1 -Target production -Release <promoted release> -Step worker-start,worker-verify -Confirm production
```

Gates enforced by the step: control `EMERGENCY_STOP`, configuration `FLOW_OUTBOUND_MODE=DISABLED`,
clock offset < 1 s with W32Time running. The worker records due reminders as "not sent (outbound
disabled)" and writes a heartbeat (Admin → Health). Rehearsed 2026-12-02 on the rehearsal target:
started DISABLED, 3 ticks, 0 deliveries, graceful stop. The worker is not persisted in PM2's
startup list unless the owner approves that separately (`persist` refuses an online worker).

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
