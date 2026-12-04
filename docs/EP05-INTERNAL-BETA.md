# EP05 — Controlled Internal Production Beta

Owner decision (2026-12-03): instead of the owner testing every feature by hand, PDA BLISS FLOW
runs a **seven-day internal beta** with about 3–5 owner-selected participants (employees and
family members) on the real production website and the real Sally LINE Official Account.
Real-user cases move into the beta; security-critical verification stays automated and mandatory.

Approved visual design is frozen (refined Sally Flex, Rich Menu V4 Sally Signature).

## 1. Milestones

| Milestone                                            | Meaning                                                                                                                                                        | Status                                                                                                                                                                                      |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. PRODUCTION READY FOR CONTROLLED INTERNAL BETA** | Every technical, security, privacy, reliability and activation gate passed; independent review blockers resolved; beta release deployed; owner approvals given | **Technically ready** (2026-12-04 12:23) — `a59e555` deployed, monitor + worker persistence active; awaiting cohort, risk acceptance, sending approval (`docs/EP05-BETA-ACTIVATION.md` §10) |
| **B. INTERNAL BETA IN PROGRESS**                     | Approved participants use production under the limits and stop conditions below                                                                                | Not started                                                                                                                                                                                 |
| **C. EP05 FINAL ACCEPTANCE**                         | Feedback reviewed; all P0/P1 resolved; P2/P3 documented or fixed in one batch; final production state verified                                                 | Not started                                                                                                                                                                                 |

Nothing is marked PASS without evidence. Real-user cases not exercised during the beta stay
"not tested" in the final report.

## 2. Technical prerequisites (status)

| Prerequisite                            | Status                                         | Evidence                                                                                                                                                                                                                          |
| --------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permanent production sending            | **Implemented, inactive** — remediated         | PRODUCTION mode (owner approval bound to target + label, expiry ≤ 120 days), never on rehearsal/dev/test. **AUD-003:** only to the owner-approved beta cohort (max 5, default deny, rechecked under lock before each push)        |
| Durable delivery controls               | Done (EP03–EP05)                               | Persistent control row; checked inside the send transaction; EMERGENCY_STOP v4 now                                                                                                                                                |
| Emergency stop and safe resume          | Done + **remediated (AUD-002)**                | Owner Console resume needs an explicit review after EMERGENCY_STOP; first uncertain outcome stops the batch at once; durable breakers (uncertain since resume, ≥ 3 FAILED / 60 min, hourly/daily limit) counted from the database |
| Notification idempotency                | Done (EP03)                                    | Unique dedupe key per appointment × destination × instant; one `X-Line-Retry-Key` per delivery; tests "never pushed twice"                                                                                                        |
| Expired reminder suppression            | Done (EP03)                                    | 10-minute window, no catch-up; tests                                                                                                                                                                                              |
| Destination authorization               | Done (EP03)                                    | Fresh authorization re-check inside the send transaction (creator, recipient, workspace, destination, policy)                                                                                                                     |
| Multi-user and workspace isolation      | Done (automated)                               | Permission matrix + MariaDB suites; real multi-user use is a beta case                                                                                                                                                            |
| Group delivery authorization/privacy    | Done in code; **sending disabled**             | PRODUCTION never sends to groups (engine constructor refuses `allowGroupPush`; group rows SUPPRESSED `group-not-enabled`)                                                                                                         |
| LINE quota safeguards                   | Done + **remediated (AUD-001)**                | Quota ledger with locked reservations; monthly FLOW budget checked against the label-independent month ledger; safety reserve; hourly/daily breakers; `production-preflight` blocks when LINE remaining ≤ reserve                 |
| Worker automatic recovery               | Ready, needs approval                          | PM2 auto-restart with back-off (DISABLED/PRODUCTION); reboot recovery by `worker-persist` (owner-approved)                                                                                                                        |
| Production authentication/authorization | Done                                           | Stage 5 + public checks: every API 401 without session; access requests need owner approval                                                                                                                                       |
| Backup and restore                      | Local: done. Offsite: **missing**              | §8                                                                                                                                                                                                                                |
| Monitoring and recovery docs            | **Implemented (AUD-004)**, task needs approval | FLOW monitor (scheduled task every 5 min, Owner Console card, `ALERTS.log`, Windows event, optional owner LINE alert); revised `docs/EP05-OPERATIONS-RUNBOOK.md`                                                                  |
| Independent review                      | **NO GO → remediated, re-audit pending**       | `docs/EP05-CODEX-INDEPENDENT-AUDIT.md`; `docs/EP05-INDEPENDENT-AUDIT-REMEDIATION.md`; `docs/EP05-CODEX-REAUDIT-HANDOVER.md`                                                                                                       |

Audit candidate `af5336d` (`20261203-232216-flow-af5336d`) received **NO GO** (AUD-001 … AUD-003
P1, AUD-004 P2) and must not be deployed. Remediation **`a59e555`**, candidate
**`20261204-111547-flow-a59e555`**: unit shared 105, design-system 14, API 262, worker 12, web 64,
scripts 12; MariaDB 140/140; typecheck, lint, Prettier, build, secret scans; rehearsal verify 35/35,
guarded migration 4 → 5, worker DISABLED 9/9 + crash restart, PRODUCTION refused on rehearsal,
monitor run, backup → restore drill OK, non-interference PASS. **Not deployed to production.**
Details: `docs/EP05-INDEPENDENT-AUDIT-REMEDIATION.md`.

## 3. Participants and access

- 3–5 people chosen by the owner. Each one: add the Sally LINE OA as a friend → open FLOW from the
  Rich Menu → sign in with LINE → request access → **the owner approves in the Owner Console**
  (approval creates their private Sally chat). Unknown users are never approved automatically.
- **Two separate owner decisions:** access approval lets a person use FLOW; adding them to the
  **beta cohort** (Owner Console → การแจ้งเตือน → ผู้ร่วมทดลอง, max 5) lets PRODUCTION send them
  reminders. Nobody is added automatically; without a cohort nothing is sent.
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

The budget is counted against FLOW's month ledger for **everything** FLOW sent this month (the
stage 4 canary already counts 1, and owner monitor alerts would count too); changing or renewing
the approval label never resets it.

When the budget or a limit is reached, reminders are not sent (recorded, never sent late) and the
hourly/daily limits additionally set EMERGENCY_STOP for owner review. Groups would cost one
message per member and are disabled. No paid LINE plan or service is introduced.

## 7. Stop conditions

| Condition                     | Automatic                                                                                        | Manual (agent daily check / participant report)                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Unexpected quota consumption  | Budget (month ledger), reserve, hourly/daily breakers; monitor: discrepancy ≥ 3 → EMERGENCY_STOP | Monitor WARNING at 1–2; no manual broadcasts from LINE OA Manager during the beta |
| Duplicate notifications       | Dedupe key + retry key prevent them by design                                                    | Any report of a duplicate → P0 → stop                                             |
| Unauthorized delivery         | Send-time authorization re-check                                                                 | Any report → P0 → stop                                                            |
| Privacy leakage               | Privacy-safe policy, no notes, no group sending                                                  | Any report → P0 → stop                                                            |
| Clock synchronization failure | Dispatch holds without a healthy LINE time sample                                                | Doctor `time.offset` ≥ 1 s → stop                                                 |
| Repeated worker errors        | ≥ 3 FAILED within 60 min (durable, across ticks/restarts) → EMERGENCY_STOP; PM2 back-off         | Monitor WARNING on restarts ≥ 5 or stale heartbeat → investigate, stop if unclear |
| Uncertain delivery state      | First DELIVERY_UNCERTAIN → EMERGENCY_STOP at once, rest of the batch released                    | Review before resume                                                              |
| Recipient outside the cohort  | Not sent (`not-in-beta-cohort`); cohort > 5 → EMERGENCY_STOP                                     | Any delivery to a non-participant → P0                                            |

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
5. Single server, single worker; no paid monitoring. The FLOW monitor (once its task is approved)
   alerts in the Owner Console, `ALERTS.log` and the Windows event log; a LINE alert to the owner
   only if separately approved. If the database is down, only the local log/event exist.
6. A new approval label starts with an empty cohort (deliberate); the owner re-adds participants.

## 9. Owner approvals needed (in order)

Nothing below is requested before the independent re-audit returns GO / GO WITH CONDITIONS.

1. **Independent re-audit** — Codex on `docs/EP05-CODEX-REAUDIT-HANDOVER.md` (remediation of
   AUD-001 … AUD-004).
2. **`Approve beta release deploy`** — deploys the re-audited candidate including the additive
   migration `20261204090000_ep05_beta_safety` (worker DISABLED, EMERGENCY_STOP; nothing sent).
3. **`Approve FLOW monitor task`** — registers the 5-minute FLOW-only monitor task. Optional:
   **`Approve monitor LINE alerts`** (≤ 5 owner alerts/day; spends LINE quota and FLOW budget).
4. **`Approve worker persistence`** — reboot recovery for the worker.
5. **`Approve production sending internal-beta-1 budget 200 until <yyyy-MM-dd>`** — starts the
   PRODUCTION worker with the §6 limits (delivery still EMERGENCY_STOP).
6. **Cohort** — approve each participant's access, then add the 3–5 participants to the beta
   cohort in the Owner Console (this is the explicit cohort approval).
7. **Accept the §8 risks** (one sentence is enough, e.g. "I accept the beta risks in §8").
8. **Resume delivery** in the Owner Console (Admin → การแจ้งเตือน → resume, with review) — the
   moment the beta starts.

Group sending, a group pilot and offsite backup remain separate decisions.
