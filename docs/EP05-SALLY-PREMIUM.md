# EP05 — Sally premium experience and final visual polish

State 2026-12-03 19:40 (+07:00): implemented, tested and staged as release candidate
**`20261203-193412-flow-4f21ae9`** (commit `4f21ae9`). **Not deployed.** Production still runs
`20261203-175224-flow-9f7812e`; delivery control EMERGENCY_STOP; worker DISABLED; the EP03 Rich Menu
(`richmenu-961bb231…`) remains Sally's default. No LINE message was sent for this work (LINE usage
still 1/300 — the stage 4 canary).

## 1. Checkpoint carried over (verified before any change)

- Stage 4 ledger: exactly 1 delivery (`owner-canary-1`, ACCEPTED 18:30:02.487, HTTP 200, attempt 1,
  no retry), automatic containment at 18:30:03.99 (EMERGENCY_STOP v4), worker DISABLED since
  18:30:17. The owner confirmed receipt and that the detail link opened the correct appointment
  (EP05-PROGRESS.md, "Stage 4 owner acceptance"). No further real message is authorized.
- Stages 5 (LINE Login published) and 6 (EP03 Rich Menu default) were completed earlier with the
  owner's approval and are left exactly as they are.

## 2. Design system (`packages/shared/src/sally-design.ts`)

One token module; templates never restate styling.

| Token group | Content                                                                                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Brand       | Deep Forest `#0B211C`, Emerald `#16836B`, Mint `#A5EFCB`, Ivory `#F8F7F2` + soft/deep variants, ink/body/muted/faint/hairline                                                                                                                                            |
| Moods       | evening (day before), morning (warm gold), today (ivory→mint), upcoming (emerald), approaching (forest→emerald, amber chip), now (bright emerald), urgent (coral — only ≤ 5 min or "ด่วน"), bill (forest/gold), changed (slate), cancelled (grey), neutral (privacy-safe) |
| Per mood    | hero gradient from/to, on-hero text, chip, avatar ring, accent, tint, CTA colour, icon tone, Sally framing                                                                                                                                                               |
| Type        | hero `3xl` (shrink-to-fit), title `lg` (max 3 lines), speech/value `sm`, label `xs`, chip/fine `xxs`                                                                                                                                                                     |
| Space/radii | hero 20px, body 18px, card 12px; chip 20px, card 14px, tile 12px, avatar 46px (92px ring)                                                                                                                                                                                |
| Assets      | `SALLY_ART` (face / drive / clock), `SALLY_ICONS` × 4 tones, `sallyCta`                                                                                                                                                                                                  |

Only properties LINE Flex supports are used: box `background` linearGradient, `cornerRadius`,
`borderWidth/Color`, per-side padding, `justifyContent`/`alignItems`, text `maxLines`,
`adjustMode: shrink-to-fit` (with `wrap: false`), baseline `icon`, button `color/height`, block
`styles`. LINE renders with the device font — no custom fonts or CSS effects in a Flex message.

## 3. Flex family (`packages/shared/src/sally-flex.ts`)

Composition for every category: gradient **hero** (category chip · kicker · key value · sub line ·
Sally in a ringed avatar) → Sally's **speech card** → **title** (≤ 3 lines) → category pill →
**icon rows** (date, time, place, group/space) → privacy note when privacy-safe → **footer** (one
CTA in the mood colour + "PDA BLISS FLOW · Sally ผู้ช่วยนัดหมายของคุณ"). All appointment text is
dynamic Flex text; nothing is baked into images. Payloads 3.9–6.3 KB (cap 10 KB; LINE 30 KB).

| Template            | Mood           | Hero value                    | Sally says (example)                      |
| ------------------- | -------------- | ----------------------------- | ----------------------------------------- |
| `previous-day`      | evening        | พรุ่งนี้ / อีก N วัน                | พรุ่งนี้มีนัดนะคะ เตรียมตัวไว้ล่วงหน้าได้เลยค่ะ        |
| `morning`           | morning/today  | start time / ทั้งวัน             | สวัสดีตอนเช้าค่ะ วันนี้คุณมีนัดนะคะ                 |
| `countdown`         | upcoming       | time left (e.g. 1 ชั่วโมง)      | อีก 1 ชั่วโมงจะถึงเวลานัดแล้วค่ะ                 |
| `approaching` (new) | approaching    | time left (e.g. 10 นาที)       | อีก 10 นาทีจะถึงเวลานัดแล้วค่ะ เตรียมตัวได้เลยนะคะ |
| `urgent`            | urgent         | time left / ถึงเวลาแล้ว         | อีก 5 นาทีจะถึงเวลานัดแล้วค่ะ                   |
| `at-time`           | now            | start time                    | ถึงเวลานัดแล้วค่ะ ขอให้เป็นนัดที่ราบรื่นนะคะ         |
| `bill-due`          | bill / neutral | amount (unit in kicker)       | วันนี้ถึงกำหนดชำระแล้วนะคะ                     |
| `changed`           | changed        | new time (old struck through) | นัดหมายนี้มีการเปลี่ยนเวลา โปรดตรวจสอบอีกครั้งนะคะ |
| `cancelled`         | cancelled      | ยกเลิก                         | นัดหมายนี้ถูกยกเลิกแล้วค่ะ                       |

Group destinations (`audience: 'group'`, FULL policy only) add a "แจ้งในกลุ่ม" chip, a group row
and "Sally · ถึงทุกคนในกลุ่ม". Group **sending** stays disabled in code (`allowGroupPush: false`).
Privacy rules are unchanged: PRIVACY_SAFE hides title, place, workspace/group, amount, category
and any bill hint; the CTA opens `/today`; the lock-screen alt text carries type, date and time only.

### Template selection (`selectReminderTemplate`)

The production canary showed a same-day calendar reminder (18:30 for an 18:40 appointment)
rendered as "นัดหมายวันนี้". Selection now uses the rule **and the actual timing** (fire time →
appointment start); the wording is computed at send time, so a calendar reminder is never labelled
as a relative one:

- RELATIVE: 0 → `at-time`; ≤ 5 min → `urgent`; ≤ 30 min → `approaching`; otherwise `countdown`
  (category "ด่วน" → `urgent`). EP03 used `urgent` up to 15 min — urgency is now proportional.
- CALENDAR day before or earlier → `previous-day`. Same day, timed appointment: lead ≤ 180 min →
  the same scale as relative; otherwise `morning` (morning or daytime mood by send hour). All-day →
  `morning`. Bills → `bill-due`.
- Callers without timing keep the EP03 behaviour. Scheduling, quota, idempotency, retries,
  emergency stop and canary limits are untouched; only the template id and wording change.

## 4. Sally assets (`apps/web/public/line/sally/`, served at `https://flow.pdabliss.com/line/sally/`)

Built by `scripts/sally-assets.mjs` from the owner-approved artwork only
(`assets/mascot/reference/sally-reference-owner.png`, 1254 × 1254): three framings, 360 × 360 PNG,
183–203 KB — `sally-face` (greeting, day before, bill, changed), `sally-drive` (whole car: upcoming,
group), `sally-clock` (clock halo: approaching, at-time, urgent); plus 24 line icons (calendar,
clock, pin, people, wallet, lock × emerald/mint/gold/coral), 96 × 96 transparent PNG, ≤ 3.6 KB.
The previous LINE avatar was only 192 × 192. Gateway: `/line/sally/<lowercase-name>.png` only
(found missing by the candidate's rehearsal verification and fixed in `4f21ae9`). The engine uses
the https link origin for images when `FLOW_FLEX_ASSET_BASE_URL` is not set — production therefore
shows Sally without a configuration change. Changing an image later: use a new file name (LINE
caches image URLs).

**Artwork that would improve the family further** (not invented here): dedicated Sally poses/
expressions in the same rendering style — a morning pose (sunrise / coffee), a hurrying or
"on the way" pose, a calm "it's time" pose, a bill/receipt pose, and a group pose (waving to
several people), each as a transparent PNG ≥ 720 px. The EP00 SVG expressions
(`assets/mascot/*.svg`) are concept vectors and do not match the approved art quality, so they
were not used.

## 5. Rich Menu v2 candidate (not uploaded, not activated)

`scripts/rich-menu-render.mjs` → `assets/rich-menu/rich-menu-v2.jpg` (2500 × 1686 JPEG, 191 KB;
LINE limit 1 MB) and `rich-menu-v2-areas.jpg` (tap-area overlay). Luxury-dark composition:
forest background with soft mint orbits; five forest "glass" tiles with mint Lucide line icons,
ivory Thai labels and spaced English labels; the emphasised **เพิ่มนัดหมาย** tile in luminous
emerald with the FLOW wordmark, a mint plus disc and Sally in a mint ring. The tap areas are read
from `assets/rich-menu/rich-menu.spec.json` (unchanged, hash `d95cbcc832aa`): same six actions and
LIFF routes; every tile sits 20 px inside its area. `rich-menu.js validate --image
assets/rich-menu/rich-menu-v2.jpg` → no spec or image issues. The EP03 menu and image stay on the
channel for rollback (`rich-menu-current-v0.png` in the preview folder).

## 6. Administration navigation and reminder UX

- Settings: "ศูนย์ผู้ดูแลระบบ" → `/admin` (shown with the owner-console permission) and, for the
  OWNER, "การแจ้งเตือนและ Sally" → `/admin/notifications`. Owner Console: the same two links. The
  server still authorizes every admin request (permission-matrix tests); `admin-nav.test.ts`
  guards the routes and the role conditions.
- Reminder editor (finding: removal already existed as a small unlabeled ✕; defaults were not
  marked; status said "คำนวณแล้ว"): each reminder is tagged **ค่าเริ่มต้น** or **เพิ่มเอง**; a
  summary lists the times set for Sally ("เวลาที่ตั้งให้ Sally แจ้งเตือน (n ครั้ง)"); past times
  read "เลยเวลาแล้ว · จะไม่ส่ง" with an explanation and a "ลบรายการที่เลยเวลาแล้ว (n)" action;
  the remove control is labelled "ลบ"; a hint explains where defaults come from. Reminder
  calculation, defaults and saved rules are unchanged. Not changed (needs a decision): omitting
  default reminders that are already past when a same-day appointment is created.

## 7. Previews (simulated — not LINE client rendering)

Dev-only `/dev/sally-gallery` (showcase build; excluded from production bundles, check extended)
renders 20 scenarios through the real `selectReminderTemplate` → `buildSallyMessage` →
`validateSallyMessage`, including the canary case, long mixed Thai/English/emoji titles, all-day,
missing optional data, no images, privacy-safe and group. A frozen copy of the EP03 builder
(dev-only) provides before/after. Captures (`scripts/sally-preview.mjs`), kept at
`D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\evidence\ep05-sally-preview\`: `sally-light.png`,
`sally-dark.png` (dark chat), `sally-small.png` (260 px bubble), `sally-compare.png`
(before/after), `rich-menu-v2.jpg`, `rich-menu-v2-areas.jpg`, `rich-menu-current-v0.png`.
Owner review page (self-contained, offline, synthetic data only; local fonts and images, no
external references): `D:\S2A_PROJECT\PDA_BLISS_FLOW\review\ep05-sally-premium\index.html`
(assets in its `assets\` folder). LINE draws Flex with the device font and its own metrics, so line breaks can differ slightly on a
phone; the first real-device check is the owner's next approved delivery.

## 8. Verification

- Unit: shared 102 (incl. 9 new: selection by timing and the canary case, every template ×
  policy × audience × images valid and ≤ 10 KB with only approved https PNGs, privacy-safe group
  leaks nothing, maxLines/shrink-to-fit, explicit backgrounds, validator rejections, asset files
  and sizes), API 204 (gateway: Sally PNGs 200; other types, missing files, traversal and
  upper-case 404), web 64 (incl. admin navigation), worker 14, design-system 10, scripts 6;
  MariaDB suite 87/87. Typecheck, lint, Prettier clean. Production bundle: no showcase code;
  secret pattern scan and configured-value scan (13 values × 790 files) clean.
- Rich Menu validator: no issues; spec hash unchanged.
- Candidate on the rehearsal target: verify 35/35; all 27 Sally images 200 `image/png`;
  `/dev/sally-gallery` 404. Rehearsal stopped (a first `stop` call left api/gateway registered
  twice; an immediate re-run removed them — rehearsal-only tooling follow-up).
- No LINE request of any kind was made for the redesign (payloads validated offline; no push,
  no validation endpoint call, no Rich Menu upload).

## 9. Deploy (needs the owner's approval of the previews)

Approval phrase: `Approve Sally redesign deploy` — deploys the candidate; sends nothing; delivery
stays EMERGENCY_STOP and the worker DISABLED; the Rich Menu is not touched.

```
$D='D:\S2A_PROJECT\pdabliss_flow\scripts\flow-deploy.ps1'
$OLD='D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261203-175224-flow-9f7812e'
$NEW='D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261203-193412-flow-4f21ae9'
powershell -NoProfile -ExecutionPolicy Bypass -File $D -Target production -Release $OLD -Step worker-stop -Confirm production
powershell -NoProfile -ExecutionPolicy Bypass -File $D -Target production -Release $NEW -Step identity,migrate,control-init,start,verify,promote,persist -Confirm production
powershell -NoProfile -ExecutionPolicy Bypass -File $D -Target production -Release $NEW -Step worker-start,worker-verify -Confirm production
```

Then: `https://flow.pdabliss.com/line/sally/sally-face.png` 200, Admin → Notifications →
ตัวอย่างข้อความ Sally shows the new designs, doctor, non-interference. No migration is pending.

Rollback (API/gateway back to `9f7812e`, worker stays stopped, then worker DISABLED):

```
powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-rollback.ps1 -Mode release -Confirm production -To D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261203-175224-flow-9f7812e
powershell -NoProfile -ExecutionPolicy Bypass -File $D -Target production -Release $OLD -Step worker-start,worker-verify -Confirm production
```

Rich Menu v2 (separate approval, after the deploy): `Approve Rich Menu v2` →
`rich-menu.js create --image assets/rich-menu/rich-menu-v2.jpg --execute --confirm=d95cbcc832aa`
(upload, not default) → read back image hash and areas → `set-default <newId> --execute
--confirm=<newId>` → owner taps all six buttons. Rollback: `set-default
richmenu-961bb231bfc1262c1952a3b1c3f91874 --execute --confirm=richmenu-961bb231bfc1262c1952a3b1c3f91874`.

## 10. Owner decisions

1. Approve (or request changes to) the Flex designs from the previews → `Approve Sally redesign deploy`.
2. Approve the Rich Menu v2 artwork → `Approve Rich Menu v2` (or keep the EP03 menu).
3. Whether to commission the additional Sally poses listed in section 4.
4. Whether past default reminders should be left out automatically on same-day appointments
   (a behaviour change; currently they are shown as "จะไม่ส่ง" and removable).
5. When the new design should first be seen on a phone: it needs a real delivery, which only an
   approved canary or the later permanent-delivery stage can produce.

## 11. Final visual refinement (owner request after reviewing the export; commit `eebe0f1`)

Targeted refinement — not a new episode. Template selection, delivery rules, privacy behaviour,
engine, worker, database and PM2 untouched. Premium v1 (candidate `4f21ae9`) stays available
for rollback and is frozen for comparison in `apps/web/src/showcase/premium-v1/`.

- **Compact composition.** Countdown and start time appear once, in the header ("เริ่ม 18:40 น. ·
  พฤหัส 3 ธ.ค.", year only when not this year); the date/time rows and the speech card are gone.
  Body = Sally's one line (text spans) → category eyebrow → title (max 3 lines) → only place and
  group. CTA `height: sm`. Measured bubble height, average of 20 scenarios: 300 px bubble
  525 → 377 px (−28%), 260 px bubble 542 → 394 px (−27%).
- **Sally's personality.** Transparent poses stand on the header's bottom edge (no circle), from
  approved artwork only (`scripts/sally-assets.mjs`): `sally-portrait` / `sally-car` (reference,
  background removed by edge flood fill) and `sally-calm` / `-attentive` / `-alert` /
  `-thoughtful` (EP00 expression vectors empty / default / reminder / thoughtful, status badge
  left out). Mood → pose: evening calm · morning/today portrait · upcoming car · approaching
  attentive · now car · urgent alert · bill thoughtful · changed attentive · cancelled calm ·
  privacy-safe bill attentive; FULL group messages show the car. "happy" stays reserved for
  confirmed success (design-system rule); "error" is not used for reminders. New file names
  only — LINE caches image URLs; existing images are never regenerated without `--force`.
- **Copy.** Sally says what to do, not what the header says (e.g. approaching: "ได้เวลาเตรียมตัว
  แล้วค่ะ เป็นกำลังใจให้นะคะ"; bill: "ชำระแล้วอย่าลืมบันทึกไว้ใน FLOW นะคะ"; cancelled: "หากต้องการ
  นัดใหม่ เพิ่มใน FLOW ได้เลยค่ะ"). Group: "ทุกท่านคะ …". Lock-screen alt text leads with the
  reminder ("[FLOW] อีก 10 นาที · <title> · <date time>"); privacy-safe alt unchanged in scope.
- **Private context.** The production-test scenario is now a private appointment (category
  "ส่วนตัว", no workspace label — the engine never labels the personal space), not "งานบริษัท".
- **Validator/renderer.** Spans (only inside text, non-empty, hex colours) and keyword `margin`
  added to `validateSallyMessage` and `SallyFlexView`.
- **Rich Menu.** v2 Emerald Luxury unchanged (sha256 `d84b20b7…`); new v3 Ivory & Emerald, v4
  Sally Signature, v5 Premium Hybrid (`scripts/rich-menu-render.mjs v3 v4 v5`), each JPEG
  2500 × 1686, 175–196 KB, same spec (hash `d95cbcc832aa`), tap areas and LIFF routes; project
  validator 0 issues each. Not uploaded, not activated.
- **Review set** (`node scripts/sally-review-export.mjs refine <dir>` + `manifest`):
  `D:\S2A_PROJECT\PDA_BLISS_FLOW\review\ep05-sally-premium\export\final-refinement\` — 20
  scenario PNGs, three contact sheets (light, dark, 260 px), two v1 → refined comparisons,
  four full-size menus, side by side, four mobile simulations, four tap-area overlays,
  `verification.json`, `README.txt` (SHA-256 of every file).
- **Tests run (affected only):** shared 105/105, API 204/204 (two copy assertions updated),
  web 64/64, worker 10/10, typecheck, lint, Prettier, showcase exclusion, secret scan. Full
  release gates (incl. the MariaDB suite) run when the owner approves a design for deployment;
  a new release candidate is built from the approved commit then.

## 12. Deployed and Rich Menu V4 active (2026-12-03 22:33–22:47 +07:00)

Owner approvals: "Approve Sally redesign deploy" (refined premium Flex, all 20 scenarios) and
"Approve Rich Menu V4 — Sally Signature" (conditional on the verified deployment). Visual
identity: Friendly × Premium × Personal Assistant — refined Flex + original Sally artwork and
approved expressions + Rich Menu V4.

- **Release** `20261203-223608-flow-a8bc4eb` (commit `a8bc4eb`, refined code `eebe0f1`);
  migrations byte-identical to the previous release (4 applied, 0 pending — migrate not run).
- **Gates:** unit shared 105, design-system 14, API 204, worker 10, web 64, scripts 6; MariaDB
  87/87; typecheck, lint, Prettier; production build + showcase exclusion; secret pattern scan
  and configured-value scan (13 values × 812 files); doctor 29 PASS (DB identity / privilege
  policy check included).
- **Rehearsal:** verify 35/35; Sally images 33/33 byte-identical; gallery 404; worker DISABLED
  9/9; rehearsal processes removed.
- **Backup:** manual production backup `pdabliss_flow-production-20261203T154100Z-manual`
  (SHA-256 `7276bde2…`), verified (checksum + GCM tag), isolated restore drill 0 problems.
- **Production:** worker-stop → identity, control-init (EMERGENCY_STOP unchanged), start, verify
  34/34, promote, persist (25 apps; worker not persisted) → worker DISABLED 9/9.
- **Public:** Sally images 33/33 over HTTPS, byte-identical; 144 payload combinations from the
  deployed build valid, no privacy leak, deep links 144/144, all 14 referenced image URLs 200
  PNG; webhook 401 (unsigned / forged / tampered), 400 (malformed), 403 (wrong destination),
  200 (signed, Sally's destination, empty events — records nothing, sends nothing).
- **Rich Menu V4:** `richmenu-461eef90d2d671571d441ab45e8d26fb` from
  `assets/rich-menu/rich-menu-v4.jpg` (SHA-256 `28af8691…`, JPEG 2500 × 1686, 175,634 B).
  LINE read-back: image byte-identical; six areas and LIFF URLs exact; default =
  `richmenu-461eef90…`; owner's chat has no per-user override (404 → the default applies).
  `rich-menu.js set-default` returned LINE 200, then the known Windows libuv exit assertion
  (result verified by read-back). The EP03 menu `richmenu-961bb231bfc1262c1952a3b1c3f91874`
  (image `459a9423…`) is kept on LINE. V2, V3, V5 not uploaded.
- **Rollback:**
  - Rich Menu → EP03: `rich-menu.js set-default richmenu-961bb231bfc1262c1952a3b1c3f91874
--execute --confirm=richmenu-961bb231bfc1262c1952a3b1c3f91874`
  - Release → `9f7812e`: `flow-rollback.ps1 -Mode release -Confirm production -To
D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261203-175224-flow-9f7812e`, then
    `flow-deploy.ps1 -Target production -Release <that> -Step worker-start,worker-verify
-Confirm production`. Candidate `4f21ae9` (premium v1) remains staged for comparison.
- **Unchanged:** control EMERGENCY_STOP v4; outbound DISABLED; deliveries 1 (stage 4 canary);
  LINE usage 1/300; no message sent.
