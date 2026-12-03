# EP05 — Controlled Internal Production Beta

Owner decision (2026-12-03): instead of the owner testing every feature by hand, PDA BLISS FLOW
runs a **seven-day internal beta** with about 3–5 owner-selected participants (employees and
family members) on the real production website and the real Sally LINE Official Account.
Real-user cases move into the beta; security-critical verification stays automated and mandatory.

Approved visual design is frozen (refined Sally Flex, Rich Menu V4 Sally Signature).

## 1. Milestones

| Milestone                                            | Meaning                                                                                                                                                        | Status                                                                                        |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **A. PRODUCTION READY FOR CONTROLLED INTERNAL BETA** | Every technical, security, privacy, reliability and activation gate passed; independent review blockers resolved; beta release deployed; owner approvals given | **Not yet** — technical work done (§2); waiting for the independent review and approvals (§9) |
| **B. INTERNAL BETA IN PROGRESS**                     | Approved participants use production under the limits and stop conditions below                                                                                | Not started                                                                                   |
| **C. EP05 FINAL ACCEPTANCE**                         | Feedback reviewed; all P0/P1 resolved; P2/P3 documented or fixed in one batch; final production state verified                                                 | Not started                                                                                   |

Nothing is marked PASS without evidence. Real-user cases not exercised during the beta stay
"not tested" in the final report.

## 2. Technical prerequisites (status)

| Prerequisite                            | Status                             | Evidence                                                                                                                                                                                                                        |
| --------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permanent production sending            | **Implemented, inactive**          | `d6672c3` + `af5336d`: PRODUCTION mode (owner approval bound to target + label, expiry ≤ 120 days), never on rehearsal/dev/test; worker, engine and PM2 definition each refuse otherwise                                        |
| Durable delivery controls               | Done (EP03–EP05)                   | Persistent control row; checked inside the send transaction; EMERGENCY_STOP v4 now                                                                                                                                              |
| Emergency stop and safe resume          | Done + extended                    | Owner Console resume needs an explicit review after EMERGENCY_STOP; server `flow-admin emergency-stop`; **new circuit breakers** set an audited EMERGENCY_STOP (hourly/daily limit, uncertain delivery, ≥ 3 failures in a tick) |
| Notification idempotency                | Done (EP03)                        | Unique dedupe key per appointment × destination × instant; one `X-Line-Retry-Key` per delivery; tests "never pushed twice"                                                                                                      |
| Expired reminder suppression            | Done (EP03)                        | 10-minute window, no catch-up; tests                                                                                                                                                                                            |
| Destination authorization               | Done (EP03)                        | Fresh authorization re-check inside the send transaction (creator, recipient, workspace, destination, policy)                                                                                                                   |
| Multi-user and workspace isolation      | Done (automated)                   | Permission matrix + MariaDB suites; real multi-user use is a beta case                                                                                                                                                          |
| Group delivery authorization/privacy    | Done in code; **sending disabled** | PRODUCTION never sends to groups (engine constructor refuses `allowGroupPush`; group rows SUPPRESSED `group-not-enabled`)                                                                                                       |
| LINE quota safeguards                   | Done + extended                    | Quota ledger with locked reservations; **new** monthly FLOW budget, safety reserve, hourly/daily breakers; `production-preflight` blocks when LINE remaining ≤ reserve                                                          |
| Worker automatic recovery               | Ready, needs approval              | PM2 auto-restart with back-off (DISABLED/PRODUCTION); reboot recovery by `worker-persist` (owner-approved)                                                                                                                      |
| Production authentication/authorization | Done                               | Stage 5 + public checks: every API 401 without session; access requests need owner approval                                                                                                                                     |
| Backup and restore                      | Local: done. Offsite: **missing**  | §8                                                                                                                                                                                                                              |
| Monitoring and recovery docs            | Done                               | `docs/EP05-OPERATIONS-RUNBOOK.md`; Admin Center worker/quota/control cards; `flow-admin production-status`                                                                                                                      |
| Independent review                      | **Pending**                        | `docs/EP05-CODEX-REVIEW-HANDOVER.md`                                                                                                                                                                                            |

Tests on `af5336d`: unit shared 105, design-system 14, API 216, worker 12, web 64, scripts 8;
MariaDB 95/95 (the 8 PRODUCTION engine tests also run on MariaDB); typecheck, lint, Prettier,
secret scans. Release candidate **`20261203-232216-flow-af5336d`**: rehearsal verify 35/35,
worker DISABLED verified, Sally images 33/33, gallery 404; `worker-production` refused on
rehearsal (candidate `d6672c3`). `production-preflight` against real production (read-only):
PASS — control EMERGENCY_STOP, 1 ACTIVE user, 1 private chat, 0 groups, 0 in flight, LINE 1/300,
ledger = LINE (discrepancy 0). **Not deployed to production.**

## 3. Participants and access

- 3–5 people chosen by the owner. Each one: add the Sally LINE OA as a friend → open FLOW from the
  Rich Menu → sign in with LINE → request access → **the owner approves in the Owner Console**
  (approval creates their private Sally chat). Unknown users are never approved automatically.
- Role: ordinary USER. No one except the owner gets administration rights.
- Workspaces: the owner creates one family and/or one company workspace and invites the
  participants who belong there (existing invitation flow). Personal appointments stay private.
- Group delivery stays disabled for the whole beta (separate gate, §9).
- Start with non-sensitive appointments. Participants are told (notice in Thai:
  `docs/beta/participant-notice-th.md`) that this is an internal beta and that important
  appointments must not rely on FLOW alone.

## 4. Real-user acceptance (collected from ordinary use, no technical tasks)

| Area                                      | Evidence collected                                                 |
| ----------------------------------------- | ------------------------------------------------------------------ |
| LINE sign-in, access approval             | Sign-in audit + participant feedback                               |
| Rich Menu navigation (V4)                 | Feedback; LIFF routes already verified 6/6                         |
| Create / edit / cancel appointments       | Audit counts (no content) + feedback                               |
| Calendar                                  | Feedback                                                           |
| Default and custom reminders; timing      | Delivery ledger (fireAt vs acceptedAt) + feedback on arrival time  |
| Private appointments                      | Feedback; any visibility surprise is P0                            |
| Family / employee workspaces, invitations | Invitation audit + feedback                                        |
| Recurring appointments                    | Feedback + series extension log                                    |
| Bill reminders                            | Feedback; "mark paid" stops later reminders                        |
| Notification readability                  | Feedback (screenshots allowed, content may be blurred)             |
| Mobile usability, ease of use             | Feedback                                                           |
| Group workflows                           | **Not in this beta** (group sending disabled) — stays "not tested" |

## 5. Feedback process (existing channels, no new system)

- Channel: the owner's existing company chat / a LINE group the owner already uses with the
  participants (not the Sally OA). One message per issue, using the Thai template in
  `docs/beta/feedback-template-th.md`: feature or screen, what happened, what was expected,
  screenshot if any, phone model, approximate time, "can I still use it normally?".
- Do not send appointment contents, other people's details or private data; blur screenshots.
- The owner forwards each item to the agent; the agent records it (ID, priority, status) in the
  beta log (§7 of `docs/EP05-OPERATIONS-RUNBOOK.md` defines where).

| Priority | Definition                                 | Response                                                                                    |
| -------- | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| **P0**   | Security, privacy or delivery-safety issue | **Emergency stop first**, then investigate the same day; beta paused until fixed + verified |
| **P1**   | Major functional blocker                   | Investigate within one working day; containment if needed; fix in a hot-fix release         |
| **P2**   | Usability / non-blocking defect            | Batched into one improvement cycle after the beta                                           |
| **P3**   | Enhancement / visual polish                | Batched; design stays frozen unless the owner decides otherwise                             |

No release per minor item: P2/P3 are batched; only P0/P1 justify a beta-time release.

## 6. Quota estimate and limits

LINE free plan: 300 messages per calendar month (reset on the 1st). December used: **1** (stage 4
canary). Each reminder to a private chat costs 1; defaults are 2 reminders per appointment
(06:00 same day, 1 hour before).

| Scenario (7 days)                 | Per day | 7 days |
| --------------------------------- | ------- | ------ |
| Low: 3 people × 1 appointment × 2 | 6       | 42     |
| Expected: 5 × 1.5 × 2             | 15      | 105    |
| High: 5 × 3 × 2                   | 30      | 210    |

Recommended approval (conservative, fits December even in the high case):

- monthly FLOW budget **200**, LINE safety reserve **30** (200 + 30 + 1 used < 300)
- daily limit **60**, hourly limit **25** (the 06:00 burst of 5 people × 3 appointments = 15)
- approval label **internal-beta-1**, expiry **7 days + 2 days margin** after the start date

When the budget or a limit is reached, reminders are not sent (recorded, never sent late) and the
hourly/daily limits additionally set EMERGENCY_STOP for owner review. Groups would cost one
message per member and are disabled. No paid LINE plan or service is introduced.

## 7. Stop conditions

| Condition                     | Automatic                                                        | Manual (agent daily check / participant report)                           |
| ----------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Unexpected quota consumption  | Budget, reserve, hourly/daily breakers                           | `production-status` discrepancy (LINE used − FLOW committed) ≥ 2 → stop   |
| Duplicate notifications       | Dedupe key + retry key prevent them by design                    | Any report of a duplicate → P0 → stop                                     |
| Unauthorized delivery         | Send-time authorization re-check                                 | Any report → P0 → stop                                                    |
| Privacy leakage               | Privacy-safe policy, no notes, no group sending                  | Any report → P0 → stop                                                    |
| Clock synchronization failure | Dispatch holds without a healthy LINE time sample                | Doctor `time.offset` ≥ 1 s → stop                                         |
| Repeated worker errors        | ≥ 3 failed deliveries in one tick → EMERGENCY_STOP; PM2 back-off | Worker restarts > 3/day or error-log lines → investigate, stop if unclear |
| Uncertain delivery state      | Any DELIVERY_UNCERTAIN → EMERGENCY_STOP                          | Review before resume                                                      |

"Stop" = `flow-admin emergency-stop` (or Owner Console), worker stays up, nothing is sent until
the owner reviews and resumes. Full procedures: `docs/EP05-OPERATIONS-RUNBOOK.md`.

## 8. Backup, recovery and accepted risks

- **Verified:** encrypted local backups (AES-256-GCM, SHA-256), nightly SYSTEM task 03:15,
  retention 14 daily + 8 weekly; manual pre-deploy backup 2026-12-03 verified and restored into
  the isolated `pdabliss_flow_restore` database with 0 problems.
- **Missing:** an **offsite copy**. Backups and their key live on the same server (`D:` drive and
  the protected profile). A disk failure, theft or ransomware on this server could lose both the
  database and its backups. **Complete disaster recovery is not claimed.**
- Recovery limits: restore drills prove the dump restores; a full server rebuild has not been
  rehearsed; recovery time not measured.

**Risks the owner accepts if the beta starts as proposed** (each must be confirmed, §9):

1. No offsite backup during the beta (data of 3–5 participants, non-sensitive at first).
2. Group delivery and the real group pilot are not part of the beta.
3. Reboot recovery depends on approving `worker-persist`; without it a reboot stops reminders
   until the agent restarts the worker.
4. LINE renders Flex with the phone's own font; minor layout differences are possible.
5. Single server, single worker; no paid monitoring — the agent's daily check plus the Admin
   Center are the monitoring.

## 9. Owner approvals needed (in order)

1. **Independent review** — run Codex on `docs/EP05-CODEX-REVIEW-HANDOVER.md`; all beta-blocking
   findings fixed and re-verified.
2. **`Approve beta release deploy`** — deploys the reviewed release (worker DISABLED, EMERGENCY_STOP;
   nothing sent).
3. **`Approve worker persistence`** — reboot recovery for the worker.
4. **`Approve production sending internal-beta-1 budget 200 until <yyyy-MM-dd>`** — starts the
   PRODUCTION worker with the §6 limits (delivery still EMERGENCY_STOP).
5. **Accept the §8 risks** (one sentence is enough, e.g. "I accept the beta risks in §8").
6. **Participants** — names/roles to the agent only if helpful; approval happens in the Owner
   Console when each person requests access.
7. **Resume delivery** in the Owner Console (Admin → การแจ้งเตือน → resume, with review) — the
   moment the beta starts.

Group sending, a group pilot and offsite backup remain separate decisions.
