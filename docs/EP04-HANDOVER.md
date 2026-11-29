# EP04 handover — Senior QA, Security & Reliability

_Prepared at the end of EP03 (2026-11-29). EP04 is **not started** and needs separate owner
authorization. EP05 (production) needs every mandatory gate below to pass first._

## 1. What EP03 delivers (to be independently re-verified in EP04)

- MariaDB-backed notification queue, worker (`apps/worker`), send-time eligibility, retry with
  stable LINE retry keys, lease recovery, quota reservations, pause / resume / emergency stop.
- Signed webhook processing for follow / unfollow / join / leave / member events, friend
  registry, group reject / unlink.
- Sally Flex family (six reminder layouts + change / cancel templates), preview gallery.
- Administration Center connected to real data (queue, deliveries, plan, quota ledger,
  friends, worker health); user-facing delivery status on appointment detail.
- Rich menu spec validation and guarded management CLI (artwork approval + activation pending).
- Evidence: [quality gates](EP03-QUALITY-GATES.md), [final acceptance](EP03-FINAL-ACCEPTANCE.md).

## 2. Release blockers carried forward (security / privacy / reliability — not cosmetic)

| ID  | Item                                                                                                                                         | Why it matters                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| B1  | AUTH01 — second real LINE account: login, approval, invitation redemption **and replay**                                                     | multi-user authentication never verified on devices |
| B2  | Multi-user privacy on real devices (private / selected / workspace visibility, member colours seen by another member)                        | privacy guarantees only automated so far            |
| B3  | Real-account offboarding: suspend, revoke, reactivate with reviewed memberships; queued deliveries suppressed                                | offboarding verified only with synthetic accounts   |
| B4  | Session restoration, logout and re-login on iPhone LINE                                                                                      | EP02 open item                                      |
| B5  | Real group delivery: approved test group, privacy-safe content, member-count billing, unlink                                                 | needs a separate approved group and participants    |
| B6  | Real-LINE items still open from EP02: whole-series edit, recurring cancellation, bill paid → unpaid                                          | EP02-FINAL-ACCEPTANCE register                      |
| B7  | Any EP03 real-LINE case marked NOT TESTED / DEFERRED in EP03-FINAL-ACCEPTANCE.md                                                             | see that register                                   |
| B8  | Rich menu: approve final artwork, activate, verify six routes on iPhone                                                                      | not activated in EP03                               |
| B9  | Independent review of webhook replay, queue races, quota concurrency, emergency stop under load, worker / DB restart, backup + restore drill | EP04 brief                                          |

## 3. EP04 polish backlog (cosmetic / usability — unchanged from EP02)

From [EP04-POLISH-BACKLOG.md](EP04-POLISH-BACKLOG.md): P1 compact mobile greeting, P2 header
and vertical spacing, P3 sticky Save / on-screen keyboard regression, P4 toast placement, P5
chronological reminder ordering, P6 member colour indicators on one's own items, P7
bill-specific wording, P8 calendar readability, P9 Administration Center polish **ADM01,
ADM02, ADM04, ADM05, ADM06, ADM07**, P10 production labels (version strings now `0.3.0-ep03`).

EP03 additions (cosmetic only): the rich-menu concept labels "เพิ่มนัดหมาย" / "กลุ่มของฉัน" vs
the brief's "สร้างนัด" / "กลุ่ม"; Flex rendering on real devices uses the device font.

## 4. Operational notes for EP04 / EP05

- Default outbound mode is `DISABLED`; `PRODUCTION` is refused by the worker until EP05 code
  enables it behind the release gate.
- `notification_control.quarantineBefore` blocks EP02-era records; production starts empty.
- The worker needs a supervisor in production (PM2 in EP05) and its own monitoring of the
  heartbeat; the Administration Center shows "not running" honestly when it stops.
- Follower-id listing needs a verified/premium OA; FLOW does not upgrade the account.
