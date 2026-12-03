# EP05 — Independent Technical Review Handover (before the internal beta)

**Reviewer:** Codex (independent). **Commit under review:** `af5336d` on `main`
(`git log 4f21ae9..af5336d` for EP05's last part; the EP04 review covered earlier code — repeat
it only where this document marks evidence as changed). **Release candidate:**
`D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261203-232216-flow-af5336d` (rehearsed, not deployed).
**Production now:** `20261203-223608-flow-a8bc4eb`, control EMERGENCY_STOP, worker DISABLED,
1 user, 1 delivery (stage 4 canary), LINE usage 1/300.

Goal: decide whether PDA BLISS FLOW may start a 7-day internal beta (3–5 approved participants,
private chats only, PRODUCTION sending under the limits in `docs/EP05-INTERNAL-BETA.md` §6).
Report findings as **BLOCKER** (must be fixed before any participant), **MAJOR**, **MINOR**, with
file:line, a concrete failure scenario and a suggested fix. Do not change production.

## 1. System in one paragraph

Fastify API + gateway (`apps/api`), React SPA/LIFF (`apps/web`), notification worker
(`apps/worker` → `apps/api/src/worker-runtime.ts` → `NotificationEngine`), MariaDB via Prisma
(`apps/api/prisma/schema.prisma`), shared domain/Flex code (`packages/shared`). One Windows
server shared with unrelated applications; PM2 7.0.4 (SYSTEM daemon) runs FLOW as `flow-api`,
`flow-gateway`, `flow-worker`; Cloudflare tunnel `flow.pdabliss.com → 127.0.0.1:6769`. LINE Login
(LIFF) authenticates; the owner approves every account. Reminders are materialized into
`notification_deliveries` and pushed with LINE's Messaging API.

## 2. Review focus and the invariants to try to break

| Area                                | Invariant                                                                                                                                                                                                                                    | Where                                                                                                                                                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security / auth                     | Every `/api/v1/*` route requires an ACTIVE session; NEW/PENDING users see no private data; only the OWNER approves access and reaches `/admin/notifications`                                                                                 | `apps/api/src/core/context.ts`, `http/v1.ts`, `domain/identity.ts`; tests `permission-matrix`, `auth`, `consolidated`                                                                                |
| Privacy                             | PRIVACY_SAFE payloads never contain title, place, workspace, amount, category, bill hint; notes never sent; alt text bounded                                                                                                                 | `packages/shared/src/sally-flex.ts`; tests `ep03-notifications`, `ep05-sally-premium`; 144-combination check of the deployed build (`shared/evidence/20261203-224700-ep05-final-public-checks.json`) |
| Multi-user isolation                | A user never sees or is reminded about another user's private appointment; workspace roles enforced on read and on send                                                                                                                      | `domain/appointments.ts`, `notifications/evaluate.ts`                                                                                                                                                |
| Production sending safety (**new**) | Nothing reaches LINE unless mode is LIVE_TEST (bounded canary) or PRODUCTION with the exact `owner-approved:production:<label>`, unexpired approval, production deployment target; control RUNNING is re-checked inside the send transaction | `apps/worker/src/config.ts`, `worker-runtime.ts`, `notifications/engine.ts` (constructor, `policy()`, `dispatch()`), `deploy/ecosystem.config.cjs`                                                   |
| Notification correctness            | One push per delivery (dedupe key + retry key); no catch-up after 10 min; authorization re-checked at send time; template by actual lead time                                                                                                | `engine.ts` (`claimDeliveries`, `record`), `evaluate.ts`, `packages/shared/src/notifications.ts`                                                                                                     |
| Group authorization                 | Group destinations never receive PRODUCTION messages; privacy-safe group payloads reveal nothing                                                                                                                                             | `engine.ts` (`group-not-enabled`; constructor refuses `allowGroupPush` in PRODUCTION)                                                                                                                |
| Quota enforcement (**new parts**)   | Monthly FLOW budget counted per quota month in the DB under a row lock; LINE quota reserve; hourly/daily limits trip EMERGENCY_STOP; budget + reserve ≤ 300                                                                                  | `engine.ts` reservation transaction (`sumLiveSessionCost`, `sumDeliveryCost`, `decideQuota`), `deployment/production.ts`                                                                             |
| Circuit breakers (**new**)          | Any DELIVERY_UNCERTAIN or ≥ 3 FAILED in a tick, or a rate limit, sets an audited EMERGENCY_STOP that only the owner can resume (with review)                                                                                                 | `engine.ts` `tripEmergencyStop`, `domain/notifications.ts` resume                                                                                                                                    |
| Worker recovery                     | Crash → PM2 restart with back-off (never for a canary); reboot → only if `worker-persist` was approved; expired approval → worker refuses to start                                                                                           | `ecosystem.config.cjs`, `scripts/flow-deploy.ps1` (`worker-persist`, `persist`)                                                                                                                      |
| Deployment / rollback               | Immutable releases from a pushed commit; verify before promote; persist never changes unrelated PM2 apps; rollback to the previous release                                                                                                   | `scripts/flow-release.ps1`, `flow-deploy.ps1`, `flow-rollback.ps1`, `flow-doctor.ps1`                                                                                                                |
| Shared-server non-interference      | FLOW touches only `flow-*` PM2 names, its own ports, its own databases/accounts; PM2 CLI runs with a cleared allow-listed environment; no secret in PM2 env or dump                                                                          | `scripts/flow-lib.ps1`, `flow-pm2-list.mjs`, doctor `-Snapshot/-CompareTo`                                                                                                                           |

Specific questions:

1. Can any path send in PRODUCTION while control is not RUNNING, after `until`, to a GROUP, or
   above the monthly budget (two workers, restarts, retries, month boundary)?
2. The hourly/daily limits use `sumDeliveryCost` filtered on `updatedAt`
   (`store/prisma.ts` `sumDeliveryCost`). Is that a sound approximation for "sent in the last
   hour/day", or can it under-count (rows updated later) or over-count?
3. `tripEmergencyStop` runs outside the reservation transaction after a rate-limit refusal.
   Can a concurrent worker still send between the refusal and the stop? (Each send re-checks
   control inside its own transaction.)
4. Is it acceptable that a persisted PRODUCTION worker resumes sending after a reboot (control is
   persistent; approval expiry bounds it)?
5. Any secret or LINE id reachable in logs, audit metadata, evidence files or the PM2 dump?

## 3. What changed in EP05 after the EP04 review

- Deployment targets, guarded tooling, MariaDB PUBLIC-grant hardening, passive production deploy.
- Stage 4 bounded canary (1 real message), stage 5 LINE Login, stage 6 Rich Menu.
- Sally premium + refined Flex (`sally-flex.ts`, `sally-design.ts`), timing-aware template
  selection, gateway `/line/sally/<name>.png`, Rich Menu V4 (`richmenu-461eef90…`).
- `d6672c3`: PRODUCTION mode, breakers, `production-preflight/-status`, `worker-production`,
  `worker-persist`, doctor changes, audit-metadata fix.
- `af5336d`: a possibly-sent retry stopped by expiry / allow-list / group rule is recorded
  DELIVERY_UNCERTAIN (was SUPPRESSED), so the breaker sees it.

## 4. How to verify (no production access needed)

```
npm ci
npm run typecheck && npm run lint && npm run format:check
npm test                      # shared 105, design-system 14, api 216, worker 12, web 64, scripts 8
npm run test:db               # MariaDB test database (95) — needs the local test DB credentials
npm run build                 # includes the showcase-exclusion check
npm run check:secrets
```

PRODUCTION tests: `apps/api/tests/support/ep03.ts` → "EP05 PRODUCTION sending policy" (8, run on
MemoryStore and MariaDB); `apps/worker/tests/worker.test.ts` (approval/limits);
`apps/api/tests/worker-runtime.test.ts`; `apps/api/tests/production-preflight.test.ts`;
`scripts/ecosystem.test.mjs`.

Production evidence (read-only, on the server): `D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\evidence\`
— doctor, verify, worker-verify, rich-menu pre/post, public checks, non-interference.

## 5. Out of scope / known and accepted for the beta (do not re-report unless you disagree)

- Group sending and the group pilot (disabled in code for PRODUCTION).
- Offsite backup (missing; documented risk).
- Single server, no paid monitoring.
- The inert PM2 daemon 32820 / `pm2.pid` (shared infrastructure; documented in EP05-PM2-DAEMON.md).
- `rich-menu.js` libuv assertion on Windows exit (tooling only; results verified by read-back).

## 6. Expected output

`docs/EP05-CODEX-REVIEW-FINDINGS.md` (or a message): verdict **GO / GO WITH CONDITIONS / NO-GO**
for the internal beta, the findings table, and which tests or evidence you ran. The agent fixes
every BLOCKER, re-runs the gates and records the result before asking the owner to start the beta.
