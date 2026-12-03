#!/usr/bin/env node
/**
 * EP05 Sally premium assets — reproducible build of the LINE-hosted images from APPROVED art only.
 *
 *   node scripts/sally-assets.mjs            (needs Google Chrome; writes apps/web/public/line/sally/)
 *
 * Source: assets/mascot/reference/sally-reference-owner.png (owner-approved Sally, 1254 × 1254).
 * Nothing is generated or redrawn: each mascot image is a framing (crop + scale) of that artwork,
 * rendered by headless Chrome. Icons are simple line glyphs in the FLOW emerald, drawn here as
 * SVG and rasterised with a transparent background. LINE Flex images must be HTTPS JPEG/PNG; the
 * files are served by the FLOW web app at https://flow.pdabliss.com/line/sally/<name>.png.
 */
import { mkdirSync, readFileSync, statSync } from 'node:fs';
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
for (const [name, frame] of Object.entries(FRAMES)) {
  const file = join(out, `${name}.png`);
  renderPng(cropHtml(frame), file, SIZE, SIZE);
  made.push(file);
}
for (const [icon, body] of Object.entries(ICONS))
  for (const [tone, color] of Object.entries(ICON_COLORS)) {
    const file = join(out, `icon-${icon}-${tone}.png`);
    renderPng(iconHtml(body, color), file, ICON_PX, ICON_PX, { transparent: true });
    made.push(file);
  }
for (const f of made) {
  const b = readFileSync(f);
  console.log(
    `${f.slice(root.length + 1)}  ${b.readUInt32BE(16)}x${b.readUInt32BE(20)}  ${statSync(f).size} bytes`,
  );
}
