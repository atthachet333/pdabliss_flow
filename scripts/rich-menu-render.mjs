#!/usr/bin/env node
/**
 * EP05 Sally Rich Menu v2 candidate — reproducible render (needs Google Chrome).
 *
 *   node scripts/rich-menu-render.mjs
 *
 * Writes assets/rich-menu/rich-menu-v2.jpg (2500 × 1686, the LINE image, ≤ 1 MB) and
 * assets/rich-menu/rich-menu-v2-areas.jpg (same image with the six tap areas of
 * assets/rich-menu/rich-menu.spec.json outlined, for alignment review). The tap areas are read
 * from the spec, so the artwork can never drift from the registered bounds.
 *
 * Only approved assets: the FLOW wordmark (assets/brand), Sally's approved artwork framing
 * (apps/web/public/line/sally/sally-face.png, from scripts/sally-assets.mjs) and IBM Plex Sans
 * Thai (OFL, already the app font). Icons are Lucide line icons (ISC), as in the web app.
 * NOTHING is uploaded or activated here.
 */
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderPng } from './lib-chrome.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const spec = JSON.parse(readFileSync(join(root, 'assets/rich-menu/rich-menu.spec.json'), 'utf8'));
const { width: W, height: H } = spec.size;
const fontDir = join(root, 'node_modules/@fontsource/ibm-plex-sans-thai/files');
const url = (p) => pathToFileURL(p).href;
const font = (w, sub) =>
  `@font-face{font-family:Plex;font-weight:${w};src:url(${url(join(fontDir, `ibm-plex-sans-thai-${sub}-${w}-normal.woff2`))}) format('woff2');}`;

// Lucide (ISC) 24-unit line icons.
const ICON = {
  today:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  new: '<path d="M12 5v14M5 12h14"/>',
  calendar:
    '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><circle cx="16" cy="16" r="1.4" fill="#A5EFCB" stroke="none"/>',
  groups:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  history:
    '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
  settings:
    '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
};
const svg = (body, size, stroke = 'currentColor', width = 1.8) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

// Tile content in spec order A–F (labels must match the registered actions).
const TILES = {
  A: { icon: 'today', th: 'วันนี้', en: 'TODAY' },
  B: { icon: 'new', th: 'เพิ่มนัดหมาย', en: 'NEW APPOINTMENT', hero: true },
  C: { icon: 'calendar', th: 'ปฏิทิน', en: 'CALENDAR' },
  D: { icon: 'groups', th: 'กลุ่มของฉัน', en: 'MY GROUPS' },
  E: { icon: 'history', th: 'ประวัติ', en: 'HISTORY' },
  F: { icon: 'settings', th: 'ตั้งค่า', en: 'SETTINGS' },
};
const INSET = 20;

function tile(area) {
  const t = TILES[area.key];
  if (!t || t.th !== area.label) throw new Error(`tile ${area.key} does not match the spec label`);
  const { x, y, width, height } = area.bounds;
  const box = `left:${x + INSET}px;top:${y + INSET}px;width:${width - 2 * INSET}px;height:${height - 2 * INSET}px`;
  if (t.hero)
    return `<div class="tile hero" style="${box}">
  <img class="mark" src="${url(join(root, 'assets/brand/flow-wordmark-ivory.svg'))}" alt="">
  <div class="sally"><img src="${url(join(root, 'apps/web/public/line/sally/sally-face.png'))}" alt=""></div>
  <div class="plus">${svg(ICON.new, 190, '#0B211C', 2.6)}</div>
  <div class="th">${t.th}</div><div class="en">${t.en}</div>
</div>`;
  return `<div class="tile" style="${box}">
  <div class="disc">${svg(ICON[t.icon], 150, '#A5EFCB', 1.7)}</div>
  <div class="th">${t.th}</div><div class="en">${t.en}</div>
</div>`;
}

function html(withAreas) {
  const areas = spec.areas;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${font(500, 'thai')}${font(700, 'thai')}${font(500, 'latin')}${font(700, 'latin')}
*{box-sizing:border-box;margin:0}
body{width:${W}px;height:${H}px;overflow:hidden;font-family:Plex,sans-serif;
  background:radial-gradient(1200px 820px at 50% 0%,#1B4A3F 0%,#0B211C 62%),#0B211C;position:relative}
.orbit{position:absolute;border-radius:50%;border:3px solid rgba(165,239,203,.10)}
.tile{position:absolute;border-radius:64px;display:flex;flex-direction:column;align-items:center;justify-content:center;
  background:linear-gradient(160deg,#1A473C 0%,#123A31 45%,#0D2B24 100%);
  box-shadow:inset 0 0 0 3px rgba(165,239,203,.16),inset 0 60px 120px rgba(165,239,203,.04)}
.disc{width:270px;height:270px;border-radius:50%;display:grid;place-items:center;margin-bottom:44px;
  background:radial-gradient(circle at 35% 30%,#24604F 0%,#163F35 72%);box-shadow:inset 0 0 0 4px rgba(165,239,203,.30)}
.th{font-weight:700;font-size:110px;line-height:1.15;color:#F8F7F2;letter-spacing:.5px}
.en{margin-top:18px;font-weight:700;font-size:44px;letter-spacing:12px;color:#A5EFCB}
.hero{background:linear-gradient(150deg,#27B08E 0%,#16836B 42%,#0E5E4C 100%);
  box-shadow:inset 0 0 0 5px rgba(165,239,203,.70),0 0 90px rgba(165,239,203,.28)}
.hero .th{color:#FFFFFF;font-size:116px}
.hero .en{color:#A5EFCB}
.hero .mark{position:absolute;left:54px;top:50px;height:62px}
.hero .sally{position:absolute;right:44px;top:34px;width:230px;height:230px;border-radius:50%;overflow:hidden;
  border:8px solid #A5EFCB;background:#F8F7F2;box-shadow:0 10px 30px rgba(7,22,18,.35)}
.hero .sally img{width:100%;height:100%;object-fit:cover}
.plus{width:300px;height:300px;border-radius:50%;display:grid;place-items:center;margin:70px 0 40px;
  background:radial-gradient(circle at 35% 30%,#D6FBE9 0%,#A5EFCB 70%);box-shadow:0 0 0 14px rgba(165,239,203,.22),0 16px 40px rgba(7,22,18,.35)}
.area{position:absolute;border:6px dashed #E5484D;color:#E5484D;font:700 54px sans-serif;padding:16px}
</style></head><body>
<div class="orbit" style="left:-420px;top:820px;width:1100px;height:1100px"></div>
<div class="orbit" style="left:1900px;top:-520px;width:1000px;height:1000px"></div>
<div class="orbit" style="left:1060px;top:-260px;width:380px;height:380px;border-color:rgba(165,239,203,.08)"></div>
${areas.map(tile).join('\n')}
${withAreas ? areas.map((a) => `<div class="area" style="left:${a.bounds.x}px;top:${a.bounds.y}px;width:${a.bounds.width}px;height:${a.bounds.height}px">${a.key} · ${a.action.uri.replace(/^.*QPWPdFGL/, '')}</div>`).join('') : ''}
</body></html>`;
}

for (const [name, withAreas] of [
  ['rich-menu-v2.png', false],
  ['rich-menu-v2-areas.png', true],
]) {
  const file = join(root, 'assets/rich-menu', name);
  // LINE limit: 1 MB. Smooth gradients compress poorly as PNG, so the image ships as JPEG
  // (Chrome encodes the screenshot as JPEG from the .jpg extension).
  const jpg = file.replace(/[.]png$/, '.jpg');
  renderPng(html(withAreas), jpg, W, H);
  console.log(`${jpg}  ${W}x${H}  ${statSync(jpg).size} bytes`);
}
