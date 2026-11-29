# EP03 LINE integration

Official contracts verified against developers.line.biz on 2026-11-29 (Messaging API
reference, "Retrying an API request", Flex Message limits, rich menus, pricing).

## 1. Clients

| Module                     | Endpoints                                                                                                                                                       | Used by           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `line/messaging.ts` (read) | `/v2/bot/info`, `/message/quota`, `/message/quota/consumption`, `/group/{id}/members/count`, `/group/{id}/summary`, `/profile/{id}`, `/insight/followers?date=` | API + worker      |
| `line/outbound.ts` (push)  | `POST /v2/bot/message/push` only                                                                                                                                | worker, LIVE_TEST |
| `cli/rich-menu.ts`         | rich menu list/default (read); create/upload/set-default only with `--execute --confirm`                                                                        | operator          |

No broadcast, narrowcast, multicast, reply or welcome messages exist. The token stays
server-side and is never logged; error objects carry only a kind and HTTP status.

## 2. Push semantics

- One HTTP attempt per call; retries are scheduled by the durable queue.
- `X-Line-Retry-Key`: UUID generated once per delivery, reused for every retry (valid 24 h at
  LINE; FLOW stops at 23 h and at fireAt + 10 min).
- 200 → `ACCEPTED`; **409** (same retry key already accepted) → `ACCEPTED` with the accepted
  request id — this is how a crash-and-retry avoids a duplicate.
- 400 / 401 / 403 → `FAILED` (definitive). 429 with "You have reached your monthly limit." →
  `QUOTA_BLOCKED` and the month is marked exhausted. Other 429 → retry with `Retry-After`.
  5xx → retry (request may have been processed: charged conservatively). Timeout → retry,
  marked "maybe sent".
- LINE may return 200 for a user who blocked the account; acceptance never means delivered
  or read.

## 3. Webhook (`POST /api/line/webhook`)

Signature (raw body HMAC-SHA256), payload shape and bot destination are checked before
anything else (EP01). EP03 changes:

- Each event is deduplicated by `webhookEventId` **and applied in the same transaction**. A
  database failure rolls both back and answers 500, so LINE's redelivery is processed instead
  of being lost as a "duplicate".
- `follow` / `unfollow` → `line_friends` (FOLLOWING / BLOCKED). Provider timestamps protect
  against out-of-order delivery. After commit, the profile display name is read (best effort,
  read-only). Blocked private recipients are suppressed (`recipient-unfollowed`).
- `join` / `leave` → group destination PENDING / REMOVED (never auto-approved; leave suppresses
  queued deliveries). After a join the group name and member count are read (read-only).
- `memberJoined` / `memberLeft` → activity time and refreshed member count. LINE group
  membership never changes FLOW membership.
- Message text, postback data and display names from events are not stored; ids are stored
  only where needed (friend registry, destination) and masked in every API response.

**Use webhook** stays OFF in the LINE console except during an approved acceptance window.

## 4. Quota

`GET /message/quota` (type `none` | `limited` + `value`) and `/quota/consumption`
(`totalUsage`, approximate, may include planned deliveries) are read by the worker every
5 minutes in LIVE_TEST and on demand by `/admin/quota`. FLOW keeps its own ledger
(reservations, commits since the last read, accepted / uncertain / blocked counts) and shows
both — provider consumption includes any other use of the same OA. Warning thresholds 70 /
90 / 100 % are shown to the owner only; no quota-warning message is ever sent. At 100 %
billable dispatch stops; there is no automatic plan upgrade or excess messaging.

Group billing (pricing page): a push to a group counts once per recipient; the member count
endpoint excludes the bot. If the count cannot be read the group is not sent to
(`group-cost-unknown`).

## 5. Friends

Four different numbers, never mixed:

| Number                             | Source                                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| LINE OA follower statistics        | `insight/followers` (yesterday UTC+9; cumulative adds, blocks) — cached 1 h (60 req/h limit) |
| Identifiable friends known to FLOW | `line_friends` from signed follow/unfollow events since webhook use                          |
| Registered FLOW identities         | `users` + `line_identities`                                                                  |
| Approved active FLOW users         | `users.status = ACTIVE`                                                                      |

Retrospective follower-id listing (`/v2/bot/followers/ids`) is available only to verified or
premium accounts; this OA is not upgraded, so the UI states the limitation and shows UNKNOWN
friendship where no event has been seen. A friendship never grants FLOW access.

## 6. Groups

Join → PENDING (no access, no test message). The owner links a pending group to an eligible
shared workspace and activates it (existing EP02 control), or **rejects** it, or later
**unlinks** it (recent LINE login; audited; queued deliveries suppressed; grants removed).
Rejoining after a leave requires a fresh registration. Everyone in a LINE group can read
group messages; PRIVATE / SELECTED appointments go to groups only as PRIVACY_SAFE, and the
privacy-safe message contains no title, location, amount, workspace or bill wording.
Disabling a FLOW account does not remove that person from a LINE group.

## 7. Deep links

Private, FULL content → `https://liff.line.me/<LIFF_ID>/appointments/<id>`; privacy-safe and
group messages → `/today`. The link carries no token; the app authenticates with LINE and
re-checks account status, membership and visibility. Marking a bill paid happens only inside
the authenticated bill detail page with its confirmation dialog (no postback mutations).
