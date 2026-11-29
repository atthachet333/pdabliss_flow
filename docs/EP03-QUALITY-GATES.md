# EP03 quality gates

_Final local runs: 2026-11-29 20:03 (implementation checkpoint) and 21:16 (closure checkpoint), identical results (Asia/Bangkok), DESKTOP-SBHSUSC, Windows PowerShell 5.1,
Node 24.15.0, npm 11.12.1 (strict checks with npm 11.21.3), MariaDB 12.3.2._

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ep03-verify.ps1
npx tsx .qa/ep03-browser/visual-qa.ts
```

## Verifier: **36 PASS, 1 intentional SKIP, 0 FAIL, 0 BLOCKED — exit 0**

| Gate | Checks                                                                                                                                                                                                                                | Result          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| V01  | tools, branch `main`, EP02 closure `c753a75` is an ancestor, MariaDB service                                                                                                                                                          | PASS            |
| V02  | `npm ci` skipped (dependencies present — **intentional skip**, tree checked instead); npm version; `npm ls --all`; Effect pin; Prisma 7.10.1 pins; **full audit 0 vulnerabilities**; **production audit 0 vulnerabilities**; licences | 7 PASS + 1 SKIP |
| V03  | guarded database names (dev, test)                                                                                                                                                                                                    | 2 PASS          |
| V04  | Prisma validate, generate, status dev, deploy test, status test, drift (dev, test, shadow + JSON metadata)                                                                                                                            | 6 PASS          |
| V05  | typecheck (all workspaces)                                                                                                                                                                                                            | PASS            |
| V06  | format apply + check (twice), stable `v1.ts` hash, lint (0 warnings)                                                                                                                                                                  | 6 PASS          |
| V07  | automated tests: **346** (shared 93, design-system 14, API 171, worker 5, web 60, scripts 3)                                                                                                                                          | PASS            |
| V08  | real MariaDB tests: **66** (EP02 49 + EP03 17)                                                                                                                                                                                        | PASS            |
| V09  | production build, showcase build (+ dev-page exclusion)                                                                                                                                                                               | 2 PASS          |
| V10  | secret file scan, full Git-history scan, real secret values vs builds                                                                                                                                                                 | 3 PASS          |
| V11  | smoke: fail-closed, configured on TEST DB, DB-down start-up refusal                                                                                                                                                                   | PASS            |
| V12  | worker on TEST DB: DISABLED and DRY_RUN one tick; PRODUCTION and unapproved LIVE_TEST refused (exit 2)                                                                                                                                | PASS            |
| V13  | push client constructed only in `line/outbound.ts` + `worker-runtime.ts`, no route/domain import; dev synthetic gate: 0 eligible synthetic reminders, 0 active synthetic series, OWNER active                                         | 3 PASS          |
| V14  | rich menu spec validation (official limits)                                                                                                                                                                                           | PASS            |

Total tests **412** (EP02 baseline 358). Two EP00 worker-scaffold tests were removed with the
scaffold and replaced by EP03 tests (see the implementation report).

## EP03 test coverage (Section 30)

| Area                                                                                                                                                                                                    | Where                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Scheduler: fixed, relative, previous-day, multiple, Bangkok, midnight, month-end, leap day, all-day, rescheduling, removal, duplicates                                                                  | `packages/shared/tests/ep03-notifications.test.ts`, `apps/api/tests/support/ep03.ts` |
| Worker: claiming, **concurrent claiming on two connection pools**, leases, restart recovery, shutdown hand-back, acceptance, 5xx / 400 / 429 / timeout, uncertain, stable retry keys, stale suppression | `ep03.ts`, `line-outbound.test.ts`, `worker.test.ts`                                 |
| Eligibility: paid, reversed payment, cancelled, superseded, revoked / suspended, unlinked group, group privacy, pause, emergency stop, quarantine, unfollowed                                           | `ep03.ts`                                                                            |
| Quota: unavailable, stale, zero, exact boundary, concurrent reservations, live cap, group cost unknown, rollover, thresholds                                                                            | `ep03-notifications.test.ts`, `ep03.ts`                                              |
| Webhook: duplicates, redelivery, out-of-order, follow / unfollow, join (pending), transactional processing                                                                                              | `ep03.ts`, existing `webhook.test.ts`                                                |
| Security / privacy: owner-only controls, recent auth, redaction of titles / amounts / bill hints, raw LINE ids never returned                                                                           | `ep03.ts`, `consolidated.ts`                                                         |
| Flex / rich menu: validity, altText, privacy-safe content, URI-only actions, template differentiation, six areas                                                                                        | `ep03-notifications.test.ts`, `rich-menu.test.ts`                                    |
| Gateway: new admin routes, exactly one public avatar file                                                                                                                                               | `config-and-gateway.test.ts`                                                         |

## Browser QA: **204 states, 0 findings, 0 unexpected HTTP**

Chromium 158 (system Chrome) and WebKit 27.2 (Playwright), widths 320, 375, 390, 430, 768,
1024, 1440; synthetic data on the TEST database with a fake LINE client (2 fake pushes, no
real request). Checked per width: Today, appointment detail with real delivery status, admin
dashboard, notifications, deliveries, dry-run plan, template gallery, quota, friends, groups,
activity, health, settings, Owner Console, appointment-form Sally preview; horizontal
overflow, clipped controls, tap targets below 24 px, page errors, console errors. At 320 and
1440: every dashboard card opened by keyboard (Enter) and returned; failure detail expanded;
pause → resume and emergency stop → reviewed resume through the UI with server state checked.
A plain member is redirected away from `/admin/notifications` and gets 404 from its API.

Findings fixed during QA: reminder-row layout crushed by the new status line at 320 px; the
web route allow-list lacked the new admin sub-pages. **Desktop / mobile WebKit is not real
iPhone LINE acceptance.**
