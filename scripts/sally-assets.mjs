#!/usr/bin/env node
/**
 * EP05 Sally premium assets — reproducible build of the LINE-hosted images from APPROVED art only.
 *
 *   node scripts/sally-assets.mjs [--force]  (needs Google Chrome; writes apps/web/public/line/sally/)
 *
 * Existing files are kept unless --force is given: LINE caches images by URL, so a published
 * image is never changed in place — a new look gets a new file name.
 *
 * Source: assets/mascot/reference/sally-reference-owner.png (owner-approved Sally, 1254 × 1254)
 * and the approved EP00 expression vectors (assets/mascot/sally-<expression>.svg). Nothing is
 * generated or redrawn: each mascot image is a framing (crop + scale) of that artwork, rendered
 * by headless Chrome.
 *
 * EP05 refinement — transparent poses, so Sally can stand on the message instead of sitting in
 * an identical circle every time:
 *   sally-portrait / sally-car  the reference artwork with its studio background removed (flood
 *                               fill from the image edge over near-white, low-saturation pixels;
 *                               the car's own outline stops the fill), edges feathered by 2 px
 *   sally-calm / -attentive /   the EP00 vector expressions empty / default / reminder /
 *   -alert / -thoughtful        thoughtful, without their status badge (Sally only) Icons are simple line glyphs in the FLOW emerald, drawn here as
 * SVG and rasterised with a transparent background. LINE Flex images must be HTTPS JPEG/PNG; the
 * files are served by the FLOW web app at https://flow.pdabliss.com/line/sally/<name>.png.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderPng } from './lib-chrome.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = join(root, 'apps/web/public/line/sally');
const reference = join(root, 'assets/mascot/reference/sally-reference-owner.png');
// Framings of the reference (source pixels: x, y, side). Background = the artwork's own ivory.
const FRAMES = {
  // Face close-up with bow — greeting, day-before, bill, changed, cancelled.
  'sally-face': { x: 262, y: 236, side: 660 },
  // The whole car — "on the way": upcoming / approaching / group.
  'sally-drive': { x: 0, y: 0, side: 1254 },
  // Clock halo and eyes — "it's time": at-time / urgent.
  'sally-clock': { x: 300, y: 10, side: 700 },
};
const SIZE = 360;
const FORCE = process.argv.includes('--force');

// Transparent cutouts of the reference (output size; source crop; 'bbox' = tight to the car).
const CUTOUTS = {
  // Head, clock halo, bow and headlights, cut at the bottom edge: Sally "peeks" up from the
  // bottom of the message header. Cheerful — morning and same-day greetings.
  'sally-portrait': { w: 360, h: 300, crop: { x: 120, y: 0, w: 960, h: 800 } },
  // The whole car standing on the header edge — upcoming, on time and group messages.
  'sally-car': { w: 360, h: 360, crop: 'bbox' },
};
// Background removal (see header). Tuned on the reference; the floor zone (y > 950) uses a
// wider tolerance so the studio floor reflection goes while the tyres (dark) stay.
const CUT = {
  step: 16,
  lum: 170,
  chroma: 48,
  floorY: 950,
  floorLum: 110,
  floorChroma: 30,
  floorStep: 30,
};

function cutoutHtml({ w, h, crop }) {
  const data = `data:image/png;base64,${readFileSync(reference).toString('base64')}`;
  return `<!doctype html><html><body style="margin:0;background:transparent">
<canvas id="o" width="${w}" height="${h}" style="display:block"></canvas>
<script>
const C = ${JSON.stringify(CUT)}, CROP = ${JSON.stringify(crop)};
const img = new Image();
img.onload = () => {
  const W = img.width, H = img.height, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, W, H), p = d.data, bg = new Uint8Array(W * H), q = new Int32Array(W * H);
  const ok = (i) => { const r = p[i*4], g = p[i*4+1], b = p[i*4+2], l = 0.3*r + 0.59*g + 0.11*b, ch = Math.max(r,g,b) - Math.min(r,g,b);
    return ((i / W) | 0) > C.floorY ? l > C.floorLum && ch < C.floorChroma : l > C.lum && ch < C.chroma; };
  const near = (a, b) => Math.abs(p[a*4]-p[b*4]) + Math.abs(p[a*4+1]-p[b*4+1]) + Math.abs(p[a*4+2]-p[b*4+2]) < (((a / W) | 0) > C.floorY ? C.floorStep : C.step);
  let h = 0, t = 0;
  const seed = (i) => { if (!bg[i] && ok(i)) { bg[i] = 1; q[t++] = i; } };
  for (let k = 0; k < W; k++) { seed(k); seed((H - 1) * W + k); }
  for (let k = 0; k < H; k++) { seed(k * W); seed(k * W + W - 1); }
  while (h < t) { const i = q[h++], xx = i % W, yy = (i / W) | 0;
    for (const j of [xx > 0 ? i - 1 : -1, xx < W - 1 ? i + 1 : -1, yy > 0 ? i - W : -1, yy < H - 1 ? i + W : -1])
      if (j >= 0 && !bg[j] && ok(j) && near(i, j)) { bg[j] = 1; q[t++] = j; } }
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let yy = 0; yy < H; yy++) for (let xx = 0; xx < W; xx++) { const i = yy * W + xx;
    if (bg[i]) { p[i*4+3] = 0; continue; }
    let n = 0, s = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const X = xx + dx, Y = yy + dy;
      if (X < 0 || Y < 0 || X >= W || Y >= H) continue; n++; s += bg[Y * W + X]; }
    if (s) p[i*4+3] = Math.round(255 * (1 - 0.85 * s / n));
    if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; }
  x.putImageData(d, 0, 0);
  let r = CROP;
  if (r === 'bbox') { const side = Math.max(x1 - x0, y1 - y0) + 8; r = { x: (x0 + x1 - side) / 2, y: y1 + 2 - side, w: side, h: side }; }
  const o = document.getElementById('o').getContext('2d');
  o.imageSmoothingQuality = 'high';
  o.drawImage(c, r.x, r.y, r.w, r.h, 0, 0, ${w}, ${h});
};
img.src = '${data}';
</script></body></html>`;
}

// EP00 expression vectors used as poses (file → expression). The status badge (the last
// element before </svg>, a circle at 204,40) is left out: in a message Sally stands alone.
const POSES = {
  'sally-calm': 'empty',
  'sally-attentive': 'default',
  'sally-alert': 'reminder',
  'sally-thoughtful': 'thoughtful',
};
function poseHtml(expression) {
  const svg = readFileSync(join(root, `assets/mascot/sally-${expression}.svg`), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*<circle cx="204" cy="40"/.test(l))
    .join('\n')
    .replace(/width="240" height="240"/, `width="${SIZE}" height="${SIZE}"`);
  return `<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`;
}

function cropHtml({ x, y, side }) {
  const scale = SIZE / side;
  const src = pathToFileURL(reference).href;
  return `<!doctype html><html><body style="margin:0;background:#F6F2EE">
<div style="position:relative;width:${SIZE}px;height:${SIZE}px;overflow:hidden">
<img src="${src}" style="position:absolute;left:${-x * scale}px;top:${-y * scale}px;width:${1254 * scale}px;height:${1254 * scale}px">
</div></body></html>`;
}

// Line icons (24-unit grid, stroke 2) — calendar, clock, pin, people, wallet, lock.
const ICONS = {
  calendar:
    '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/><circle cx="15.5" cy="15" r="1.2" fill="C"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  pin: '<path d="M12 21s-6.5-6.1-6.5-11a6.5 6.5 0 0 1 13 0c0 4.9-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  people:
    '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5"/><path d="M15.5 5.6a3 3 0 0 1 0 5.8M17.2 14.7c1.8.6 3 2.2 3.3 4.8"/>',
  wallet:
    '<rect x="3.5" y="6" width="17" height="13" rx="3"/><path d="M3.5 10h17"/><circle cx="16.5" cy="14.5" r="1.2" fill="C"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
};
const ICON_COLORS = { emerald: '#16836B', mint: '#A5EFCB', gold: '#A8701A', coral: '#C2412D' };
const ICON_PX = 96;

function iconHtml(body, color) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${ICON_PX}" height="${ICON_PX}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body.replaceAll('"C"', `"${color}"`)}</svg>`;
  return `<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`;
}

mkdirSync(out, { recursive: true });
const made = [];
const make = (name, render) => {
  const file = join(out, `${name}.png`);
  if (FORCE || !existsSync(file)) render(file);
  made.push(file);
};
for (const [name, frame] of Object.entries(FRAMES))
  make(name, (file) => renderPng(cropHtml(frame), file, SIZE, SIZE));
for (const [name, cut] of Object.entries(CUTOUTS))
  make(name, (file) =>
    renderPng(cutoutHtml(cut), file, cut.w, cut.h, { transparent: true, waitMs: 10_000 }),
  );
for (const [name, expression] of Object.entries(POSES))
  make(name, (file) => renderPng(poseHtml(expression), file, SIZE, SIZE, { transparent: true }));
for (const [icon, body] of Object.entries(ICONS))
  for (const [tone, color] of Object.entries(ICON_COLORS))
    make(`icon-${icon}-${tone}`, (file) =>
      renderPng(iconHtml(body, color), file, ICON_PX, ICON_PX, { transparent: true }),
    );
for (const f of made) {
  const b = readFileSync(f);
  console.log(
    `${f.slice(root.length + 1)}  ${b.readUInt32BE(16)}x${b.readUInt32BE(20)}  ${statSync(f).size} bytes`,
  );
}
