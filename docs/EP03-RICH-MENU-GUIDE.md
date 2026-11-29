# EP03 Sally rich menu guide

## Spec

`assets/rich-menu/rich-menu.spec.json` — 2500 × 1686, `selected: true`, chat bar "เมนู FLOW",
six URI areas (2 rows × 3 columns: 833 / 834 / 833 px wide, 843 px high), each an
`https://liff.line.me/2012804685-QPWPdFGL/<route>` deep link:

| Area | Artwork label | Route               |
| ---- | ------------- | ------------------- |
| A    | วันนี้           | `/today`            |
| B    | เพิ่มนัดหมาย     | `/appointments/new` |
| C    | ปฏิทิน          | `/calendar`         |
| D    | กลุ่มของฉัน      | `/groups`           |
| E    | ประวัติ         | `/history`          |
| F    | ตั้งค่า          | `/settings`         |

All six routes exist in `apps/web/src/app/FlowApplication.tsx`; the LIFF SDK forwards the
path after `liff.init()`. No temporary tunnel host appears in any action.

`node apps/api/dist/cli/rich-menu.js validate --image <file>` checks: size 800–2500 wide,
≥ 250 high, ratio ≥ 1.45; chat bar ≤ 14 chars; exactly six non-overlapping areas covering the
image; https LIFF links to the approved LIFF id and known routes; image PNG/JPEG, exact size,
≤ 1 MB (verified against the official rich-menu documentation, 2026-11-29). Spec hash
`d95cbcc832aa`.

## Artwork status — **owner approval required**

The repository contains only the EP00 **concept** vector (`rich-menu-concept.svg`, marked
"pending owner review"); there is no approved final raster. EP03 rendered a review candidate
from that concept with headless Chrome: `.qa/ep03/rich-menu-candidate.png` (2500 × 1686,
200,017 bytes, passes every check, not committed, not uploaded). It shows the owner-approved
Sally avatar, the FLOW mark and the six labels above. Note the concept labels say
"เพิ่มนัดหมาย" and "กลุ่มของฉัน" (the EP03 brief calls them "สร้างนัด" and "กลุ่ม").

Before any upload the owner must either approve this candidate (as is) or supply the exact
approved image.

## Safe management workflow

```powershell
node apps/api/dist/cli/rich-menu.js inspect      # read-only: current default id + list
node apps/api/dist/cli/rich-menu.js validate --image <approved.png>
# owner authorization 1: create + upload (NOT default, nobody sees it yet)
node apps/api/dist/cli/rich-menu.js create --image <approved.png> --execute --confirm=d95cbcc832aa
# owner authorization 2: make it the default for all users
node apps/api/dist/cli/rich-menu.js set-default <newId> --execute --confirm=<newId>
```

Rollback: `set-default <previous default id recorded by inspect>`, or
`clear-default --execute --confirm=clear` if there was none. Nothing deletes a rich menu.
The tool never touches another channel (it uses only this channel's token) and never
changes the existing menu without a separate, explicit authorization.

## EP03 status

**Uploaded, not activated** (owner authorization "upload only, not default", 29 Nov 2026):
`richmenu-961bb231bfc1262c1952a3b1c3f91874`, image HTTP 200. Read back from LINE: six areas
with the expected bounds and LIFF links; stored image byte-identical to the candidate
(SHA-256 `459a9423229ccd3a09ead3270dd923bdd16f21e279a8e93dcdb7ed22e9aef6ee`). The OA has **no
default rich menu**, so nothing changed for users. Final artwork approval, `set-default` and
real-device verification of the six routes remain pending (EP04 P11). Rollback after a future
activation: `clear-default --execute --confirm=clear` (there was no previous default).
