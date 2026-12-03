#!/usr/bin/env node
/**
 * EP05 Sally Rich Menu candidates — reproducible render (needs Google Chrome).
 *
 *   node scripts/rich-menu-render.mjs [v2|v3|v4|v5 ...] [--force]
 *
 *   v2  Emerald Luxury   (EP05 premium; kept unchanged)
 *   v3  Ivory & Emerald  (EP05 final refinement)
 *   v4  Sally Signature  (EP05 final refinement)
 *   v5  Premium Hybrid   (EP05 final refinement)
 *
 * Writes assets/rich-menu/rich-menu-<v>.jpg (2500 × 1686, the LINE image, ≤ 1 MB) and
 * assets/rich-menu/rich-menu-<v>-areas.jpg (same image with the six tap areas of
 * assets/rich-menu/rich-menu.spec.json outlined, for alignment review). The tap areas are read
 * from the spec, so the artwork can never drift from the registered bounds; every tile is drawn
 * inside its own area and clips its content (overflow hidden), so no artwork crosses a boundary.
 * Existing files are kept unless --force is given (a reviewed candidate never changes silently).
 *
 * Only approved assets: the FLOW wordmark (assets/brand), Sally's approved artwork
 * (apps/web/public/line/sally/*, from scripts/sally-assets.mjs) and IBM Plex Sans Thai (OFL,
 * already the app font). Icons are Lucide line icons (ISC), as in the web app.
 * NOTHING is uploaded or activated here.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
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

function v2Html(withAreas) {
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

// ───────────────────────── EP05 final refinement: v3, v4, v5

const sally = (name) => url(join(root, `apps/web/public/line/sally/${name}.png`));
const wordmark = (tone) =>
  url(join(root, `assets/brand/flow-wordmark${tone === 'ivory' ? '-ivory' : ''}.svg`));

const areaOverlay = () =>
  spec.areas
    .map(
      (a) =>
        `<div class="area" style="left:${a.bounds.x}px;top:${a.bounds.y}px;width:${a.bounds.width}px;height:${a.bounds.height}px">${a.key} · ${a.action.uri.replace(/^.*QPWPdFGL/, '')}</div>`,
    )
    .join('');

/** Shared page frame: fonts, absolute tiles cut to their area (inset), clipped content. */
function page(css, tiles, withAreas, decor = '') {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${font(500, 'thai')}${font(700, 'thai')}${font(500, 'latin')}${font(700, 'latin')}
*{box-sizing:border-box;margin:0}
body{width:${W}px;height:${H}px;overflow:hidden;font-family:Plex,sans-serif;position:relative}
.tile{position:absolute;overflow:hidden;display:flex;flex-direction:column;align-items:center;justify-content:center}
.area{position:absolute;border:6px dashed #E5484D;color:#E5484D;font:700 54px sans-serif;padding:16px}
${css}
</style></head><body>${decor}${tiles}${withAreas ? areaOverlay() : ''}</body></html>`;
}

function tileBox(area, inset) {
  const t = TILES[area.key];
  if (!t || t.th !== area.label) throw new Error(`tile ${area.key} does not match the spec label`);
  const { x, y, width, height } = area.bounds;
  return {
    t,
    style: `left:${x + inset}px;top:${y + inset}px;width:${width - 2 * inset}px;height:${height - 2 * inset}px`,
  };
}

const THEMES = {
  /** V3 Ivory & Emerald — warm ivory, white cards with real depth, emerald squircle badges. */
  v3(withAreas) {
    const tiles = spec.areas
      .map((a) => {
        const { t, style } = tileBox(a, 30);
        if (t.hero)
          return `<div class="tile hero" style="${style}">
  <img class="mark" src="${wordmark('ivory')}" alt="">
  <div class="glow"></div><img class="car" src="${sally('sally-car')}" alt="">
  <div class="plus">${svg(ICON.new, 170, '#0B211C', 2.6)}</div>
  <div class="th">${t.th}</div><div class="en">${t.en}</div></div>`;
        return `<div class="tile card" style="${style}">
  <div class="badge">${svg(ICON[t.icon], 136, '#F8F7F2', 1.8)}</div>
  <div class="th">${t.th}</div><div class="en">${t.en}</div></div>`;
      })
      .join('\n');
    return page(
      `body{background:radial-gradient(900px 700px at 0% 100%,rgba(165,239,203,.30),transparent 70%),
  radial-gradient(900px 700px at 100% 0%,rgba(165,239,203,.22),transparent 70%),linear-gradient(180deg,#FBFAF6,#F1EEE4)}
.card{border-radius:76px;background:linear-gradient(170deg,#FFFFFF 0%,#FCFBF7 100%);
  box-shadow:0 3px 0 rgba(11,33,28,.04),0 30px 60px -28px rgba(11,33,28,.30),inset 0 0 0 3px rgba(22,131,107,.09)}
.badge{width:236px;height:236px;border-radius:72px;display:grid;place-items:center;margin-bottom:46px;
  background:linear-gradient(150deg,#22A884 0%,#16836B 45%,#0E5E4C 100%);
  box-shadow:0 22px 40px -16px rgba(14,94,76,.60),inset 0 4px 0 rgba(255,255,255,.22)}
.th{font-weight:700;font-size:106px;line-height:1.15;color:#0B211C}
.en{margin-top:14px;font-weight:700;font-size:40px;letter-spacing:12px;color:#16836B}
.hero{border-radius:76px;background:linear-gradient(165deg,#16836B 0%,#0E5E4C 46%,#0B211C 100%);
  box-shadow:0 34px 70px -26px rgba(11,33,28,.55),inset 0 0 0 4px rgba(165,239,203,.45)}
.hero .mark{position:absolute;left:56px;top:56px;height:60px}
.hero .glow{position:absolute;right:-40px;top:-30px;width:400px;height:360px;border-radius:50%;
  background:radial-gradient(closest-side,rgba(165,239,203,.42),transparent)}
.hero .car{position:absolute;right:26px;top:22px;width:270px}
.plus{width:262px;height:262px;border-radius:50%;display:grid;place-items:center;margin:96px 0 40px;
  background:radial-gradient(circle at 35% 30%,#FFFFFF 0%,#E7F8EF 75%);box-shadow:0 0 0 14px rgba(248,247,242,.14),0 18px 40px rgba(7,22,18,.40)}
.hero .th{color:#FFFFFF;font-size:112px}.hero .en{color:#A5EFCB}`,
      tiles,
      withAreas,
    );
  },

  /** V4 Sally Signature — soft mint/ivory pastels, Sally peeking up from the New tile. */
  v4(withAreas) {
    const tint = {
      A: ['#FFF6E2', '#FCEBC4', '#B7791F'],
      C: ['#ECF9F2', '#D5F2E3', '#16836B'],
      D: ['#EEF5FB', '#DCEAF6', '#34566E'],
      E: ['#F3F1F8', '#E6E2F1', '#5B5378'],
      F: ['#F7F4EE', '#ECE6DA', '#6B5B3E'],
    };
    const tiles = spec.areas
      .map((a) => {
        const { t, style } = tileBox(a, 26);
        if (t.hero)
          return `<div class="tile hero" style="${style}">
  <div class="sun"></div>
  <div class="head"><div class="th">${t.th}</div><div class="en">${t.en}</div></div>
  <img class="peek" src="${sally('sally-portrait')}" alt="">
  <div class="bubble">${svg(ICON.new, 120, '#FFFFFF', 3)}</div></div>`;
        const [from, to, ink] = tint[a.key];
        return `<div class="tile soft" style="${style};background:linear-gradient(160deg,${from},${to})">
  <div class="dot" style="color:${ink}">${svg(ICON[t.icon], 132, 'currentColor', 1.9)}</div>
  <div class="th">${t.th}</div><div class="en" style="color:${ink}">${t.en}</div></div>`;
      })
      .join('\n');
    return page(
      `body{background:linear-gradient(180deg,#FBFAF5,#F4F1E8)}
.soft{border-radius:96px;box-shadow:inset 0 0 0 3px rgba(255,255,255,.75),0 20px 50px -30px rgba(11,33,28,.30)}
.dot{width:232px;height:232px;border-radius:50%;display:grid;place-items:center;margin-bottom:44px;background:#FFFFFF;
  box-shadow:0 16px 34px -14px rgba(11,33,28,.28),inset 0 0 0 3px rgba(11,33,28,.04)}
.th{font-weight:700;font-size:104px;line-height:1.15;color:#0B211C}
.en{margin-top:14px;font-weight:700;font-size:38px;letter-spacing:11px}
.hero{border-radius:96px;justify-content:flex-start;
  background:radial-gradient(520px 420px at 50% 100%,#FFFFFF 0%,rgba(255,255,255,0) 70%),linear-gradient(175deg,#C9F3DE 0%,#A5EFCB 55%,#8FE3BC 100%);
  box-shadow:inset 0 0 0 4px rgba(255,255,255,.8),0 26px 60px -28px rgba(14,94,76,.55)}
.hero .head{margin-top:70px;text-align:center}
.hero .th{font-size:112px;color:#0B211C}.hero .en{color:#0E5E4C}
.hero .sun{position:absolute;left:50%;bottom:-260px;width:760px;height:760px;margin-left:-380px;border-radius:50%;
  border:4px solid rgba(255,255,255,.55)}
.peek{position:absolute;left:50%;bottom:0;width:520px;margin-left:-260px}
.bubble{position:absolute;left:84px;top:410px;width:168px;height:168px;border-radius:50%;display:grid;place-items:center;
  background:linear-gradient(150deg,#22A884,#0E5E4C);box-shadow:0 0 0 12px rgba(255,255,255,.75),0 16px 30px rgba(14,94,76,.45)}`,
      tiles,
      withAreas,
    );
  },

  /** V5 Premium Hybrid — forest frame, ivory tiles for reading, one luxurious dark hero. */
  v5(withAreas) {
    const tiles = spec.areas
      .map((a) => {
        const { t, style } = tileBox(a, 24);
        if (t.hero)
          return `<div class="tile hero" style="${style}">
  <img class="mark" src="${wordmark('ivory')}" alt="">
  <div class="halo"></div><img class="car" src="${sally('sally-car')}" alt="">
  <div class="plus">${svg(ICON.new, 130, '#0B211C', 2.8)}</div>
  <div class="copy"><div class="th">${t.th}</div><div class="en">${t.en}</div></div></div>`;
        return `<div class="tile light" style="${style}">
  <div class="disc">${svg(ICON[t.icon], 130, '#A5EFCB', 1.8)}</div>
  <div class="th">${t.th}</div><div class="en">${t.en}</div></div>`;
      })
      .join('\n');
    return page(
      `body{background:radial-gradient(1100px 760px at 50% 0%,#1B4A3F 0%,#0B211C 65%),#0B211C}
.light{border-radius:64px;background:linear-gradient(170deg,#FBFAF6 0%,#F1EEE4 100%);
  box-shadow:inset 0 0 0 3px rgba(255,255,255,.6),0 24px 50px -24px rgba(0,0,0,.55)}
.disc{width:228px;height:228px;border-radius:50%;display:grid;place-items:center;margin-bottom:44px;
  background:radial-gradient(circle at 35% 30%,#1B4A3F 0%,#0B211C 75%);box-shadow:0 0 0 8px rgba(22,131,107,.14)}
.th{font-weight:700;font-size:104px;line-height:1.15;color:#0B211C}
.en{margin-top:14px;font-weight:700;font-size:38px;letter-spacing:11px;color:#16836B}
.hero{border-radius:64px;align-items:flex-start;justify-content:flex-start;padding:236px 0 0 70px;
  background:linear-gradient(155deg,#1E9C7C 0%,#16836B 34%,#0E5E4C 70%,#0B3A30 100%);
  box-shadow:inset 0 0 0 5px rgba(165,239,203,.65),0 0 90px rgba(165,239,203,.25)}
.hero .mark{position:absolute;left:70px;top:62px;height:60px}
.hero .halo{position:absolute;right:-90px;bottom:-140px;width:560px;height:440px;border-radius:50%;
  background:radial-gradient(closest-side,rgba(165,239,203,.50),transparent)}
.hero .car{position:absolute;right:30px;bottom:14px;width:330px}
.plus{position:absolute;right:56px;top:44px;width:176px;height:176px;border-radius:50%;display:grid;place-items:center;
  background:radial-gradient(circle at 35% 30%,#E7FBF1 0%,#A5EFCB 72%);box-shadow:0 0 0 12px rgba(165,239,203,.20),0 14px 30px rgba(7,22,18,.40)}
.hero .copy{text-align:left}.hero .th{color:#FFFFFF;font-size:110px}.hero .en{color:#A5EFCB}`,
      tiles,
      withAreas,
    );
  },
};

const FORCE = process.argv.includes('--force');
const wanted = process.argv.slice(2).filter((a) => /^v[2-5]$/.test(a));
for (const v of wanted.length ? wanted : ['v2', 'v3', 'v4', 'v5'])
  for (const withAreas of [false, true]) {
    // LINE limit: 1 MB. Smooth gradients compress poorly as PNG, so the image ships as JPEG
    // (Chrome encodes the screenshot as JPEG from the .jpg extension).
    const jpg = join(root, 'assets/rich-menu', `rich-menu-${v}${withAreas ? '-areas' : ''}.jpg`);
    if (!FORCE && existsSync(jpg)) {
      console.log(`${jpg}  kept (use --force to re-render)`);
      continue;
    }
    renderPng(v === 'v2' ? v2Html(withAreas) : THEMES[v](withAreas), jpg, W, H);
    console.log(`${jpg}  ${W}x${H}  ${statSync(jpg).size} bytes`);
  }
