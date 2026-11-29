# EP03 Sally Flex Message guide (RD07)

Source: `packages/shared/src/sally-flex.ts` (`buildSallyMessage`, `validateSallyMessage`).
The worker, the appointment-form preview and the admin gallery (`/admin/notifications/templates`)
all use this one builder, so what the owner previews is what LINE receives.

## Template family

The family is chosen by `selectReminderTemplate` from the rule and item kind (never from the
category when the content policy is PRIVACY_SAFE):

| Template       | When                                                   | Layout (not only colour)                                      | Sally line (Thai)                                   |
| -------------- | ------------------------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------- |
| `previous-day` | CALENDAR rule, day offset ≤ −1                         | Forest header; mint **date tile** (day number) + details      | พรุ่งนี้มีนัดนะคะ / อีก N วันจะถึงวันนัดนะคะ                   |
| `morning`      | CALENDAR rule on the day                               | **Ivory** header; very large start time                       | สวัสดีตอนเช้าค่ะ วันนี้คุณมีนัดนะคะ (afternoon: วันนี้คุณมีนัดนะคะ) |
| `countdown`    | RELATIVE, more than 15 minutes                         | Emerald header; mint **countdown chip** computed at send time | อีก 1 ชั่วโมงจะถึงเวลานัดแล้วค่ะ                           |
| `at-time`      | RELATIVE 0                                             | Full emerald **“ได้เวลาแล้ว” banner**                           | ถึงเวลานัดแล้วค่ะ                                       |
| `urgent`       | RELATIVE 1–15 minutes, or the urgent category          | **Red** header “ด่วน · ใกล้ถึงเวลา”, red chip, red button        | อีก 5 นาทีจะถึงเวลานัดแล้วค่ะ                             |
| `bill-due`     | any rule of a BILL                                     | Mint header “ครบกำหนดชำระ”, **large amount**, due date        | วันนี้ถึงกำหนดชำระแล้วนะคะ / พรุ่งนี้ครบกำหนดชำระนะคะ        |
| `changed`      | template service only — not sent automatically in EP03 | previous time struck through                                  | นัดหมายนี้มีการเปลี่ยนเวลา โปรดตรวจสอบอีกครั้งนะคะ           |
| `cancelled`    | template service only — not sent automatically in EP03 | muted header                                                  | นัดหมายนี้ถูกยกเลิกแล้วค่ะ                                 |

Countdown text uses the real send time (a reminder sent 3 minutes late says "อีก 57 นาที").
Bills use payment wording, never appointment wording; a paid occurrence is never reminded and
no payment confirmation message is sent.

Brand: Deep Forest `#0B211C`, Emerald `#16836B`, Mint `#A5EFCB`, Ivory `#F8F7F2`. The header
shows the owner-approved Sally avatar (192 px PNG derived from
`assets/mascot/web/sally-avatar-512.png`, served at `/line/sally-avatar.png`) when
`FLOW_FLEX_ASSET_BASE_URL` points to a public https origin; otherwise the header is text-only
("Sally · FLOW"). No third-party artwork.

## Content rules

| Field                 | FULL (private chat, or WORKSPACE-visible to a group) | PRIVACY_SAFE                 |
| --------------------- | ---------------------------------------------------- | ---------------------------- |
| Reminder type / time  | yes                                                  | yes                          |
| Title                 | yes                                                  | "นัดหมายของคุณ"                |
| Date / time           | yes                                                  | yes                          |
| Location              | yes                                                  | no                           |
| Workspace label       | shared workspaces only                               | no                           |
| Bill amount / wording | yes                                                  | no (generic "แจ้งเตือนรายการ") |
| Notes                 | **never**                                            | **never**                    |
| Link                  | `/appointments/<id>`                                 | `/today`                     |

altText (shown on the lock screen) follows the same rules: privacy-safe alt text contains
only the reminder type, date and time.

## Validation

`validateSallyMessage` allows only `box`, `text`, `button`, `image`, `separator`, `filler`;
buttons must be https `uri` actions (no postback); images https; altText ≤ 400 characters
(LINE allows 1,500); payload ≤ 10,000 bytes (LINE bubble limit 30 KB); nesting ≤ 10. The
worker refuses to send an invalid message (`FAILED template-invalid`).

## Known rendering limitations

LINE renders with the device font, not IBM Plex Sans Thai; spacing differs slightly from the
HTML preview. Flex cannot draw the web app's icons, so families are distinguished by layout,
header colour and wording. The mascot image requires a public https asset origin; during a
temporary tunnel test the tunnel origin can be used, in production `https://flow.pdabliss.com`.
