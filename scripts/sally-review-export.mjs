#!/usr/bin/env node
/**
 * EP05 Sally review export — portable PNG previews for the owner (synthetic data, nothing sent).
 *
 *   node scripts/sally-review-export.mjs capture <exportDir>     (needs the showcase build:
 *                                                                npm run build:showcase -w @flow/web)
 *   node scripts/sally-review-export.mjs verify  <extractedReviewDir> <screenshot.png>
 *   node scripts/sally-review-export.mjs refine  <exportDir>     (EP05 final refinement set:
 *        refined Flex, premium v1 → refined comparisons with measured heights, Rich Menu
 *        v2–v5 full size, side by side, mobile simulation and tap-area verification)
 *
 * Drives headless Chrome through the DevTools protocol (loopback only) so every Flex card is an
 * exact element crop at 2× pixel density. The dev-only /dev/sally-gallery is served from
 * apps/web/dist-showcase by a loopback server inside this process; it renders the REAL
 * selectReminderTemplate → buildSallyMessage → validateSallyMessage output with synthetic data.
 * No network request leaves the machine; LINE is never contacted.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CHROME = [
  process.env.FLOW_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => p && existsSync(p));
if (!CHROME) throw new Error('Chrome or Edge is required (set FLOW_CHROME).');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Scenario ids and titles of apps/web/src/showcase/SallyGallery.tsx, in gallery order.
const SCENARIOS = [
  ['previous-day', 'day-before 18:00'],
  ['morning', 'morning 06:00'],
  ['today', 'same-day afternoon 13:00'],
  ['countdown', '1 hour before'],
  ['approaching', '10 minutes before'],
  ['canary', 'production test 18:30 for 18:40'],
  ['urgent', '5 minutes before'],
  ['urgent-category', 'urgent category 30 minutes'],
  ['at-time', 'on time'],
  ['bill', 'bill due today with amount'],
  ['bill-tomorrow', 'bill due tomorrow no amount'],
  ['bill-private', 'bill privacy-safe'],
  ['group', 'group shared appointment'],
  ['group-private', 'group privacy-safe'],
  ['changed', 'changed time'],
  ['cancelled', 'cancelled'],
  ['long-title', 'very long title'],
  ['all-day', 'all-day'],
  ['minimal', 'minimal data no images'],
  ['private-safe', 'privacy-safe private'],
];

// ───────────────────────── Chrome DevTools protocol (minimal)

async function launch() {
  const profile = join(tmpdir(), `flow-review-${process.pid}-${Date.now()}`);
  mkdirSync(profile, { recursive: true });
  const proc = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--allow-file-access-from-files',
      `--user-data-dir=${profile}`,
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150 && !existsSync(portFile); i++) await sleep(100);
  if (!existsSync(portFile)) throw new Error('Chrome did not open a DevTools port');
  const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  let pages = [];
  for (let i = 0; i < 50 && !pages.length; i++) {
    pages = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(
      (t) => t.type === 'page',
    );
    if (!pages.length) await sleep(100);
  }
  const page = await connect(pages[0].webSocketDebuggerUrl);
  const close = async () => {
    try {
      const b = await connect(version.webSocketDebuggerUrl);
      await b.send('Browser.close').catch(() => undefined);
    } catch {
      proc.kill();
    }
    await sleep(500);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // the browser may still hold the profile for a moment
    }
  };
  return { page, close };
}

function connect(url) {
  return new Promise((ok, fail) => {
    const ws = new WebSocket(url);
    let id = 0;
    const waiting = new Map();
    const listeners = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id && waiting.has(m.id)) {
        const { res, rej } = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.error) rej(new Error(`${m.error.message}`));
        else res(m.result);
      } else if (m.method) for (const l of listeners) l(m);
    };
    ws.onerror = () => fail(new Error('DevTools connection failed'));
    ws.onopen = () =>
      ok({
        send: (method, params = {}) =>
          new Promise((res, rej) => {
            waiting.set(++id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
          }),
        once: (method) =>
          new Promise((res) => {
            const l = (m) => {
              if (m.method === method) {
                listeners.splice(listeners.indexOf(l), 1);
                res(m.params);
              }
            };
            listeners.push(l);
          }),
      });
  });
}

async function open(page, url, width, height = 900) {
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const loaded = page.once('Page.loadEventFired');
  await page.send('Page.navigate', { url });
  await loaded;
  // Fonts, images and the lazily loaded gallery route must all be ready.
  const r = await page.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      for (let i = 0; i < 100 && !document.querySelector('main section, img'); i++) await new Promise(r => setTimeout(r, 100));
      await document.fonts.ready;
      await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
      await new Promise(r => setTimeout(r, 600));
      return { images: document.images.length, broken: [...document.images].filter(i => !i.naturalWidth).map(i => i.getAttribute('src')),
               plex: document.fonts.check('16px Plex') || document.fonts.check('16px "IBM Plex Sans Thai"') };
    })()`,
  });
  return r.result.value;
}

async function rectOf(page, selector) {
  const r = await page.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
      const b = e.getBoundingClientRect(); return { x: b.left + scrollX, y: b.top + scrollY, width: b.width, height: b.height }; })()`,
  });
  if (!r.result.value) throw new Error(`element not found: ${selector}`);
  return r.result.value;
}

/** From the top of `top` to the bottom of `bottom` (content only, no trailing page space). */
async function spanOf(page, top, bottom) {
  const a = await rectOf(page, top);
  const b = await rectOf(page, bottom);
  return { x: a.x, y: a.y, width: a.width, height: b.y + b.height - a.y + 24 };
}

async function shoot(page, clip, scale, file, pad = 16) {
  const c = {
    x: Math.max(0, Math.floor(clip.x - pad)),
    y: Math.max(0, Math.floor(clip.y - pad)),
    width: Math.ceil(clip.width + 2 * pad),
    height: Math.ceil(clip.height + 2 * pad),
    scale,
  };
  const r = await page.send('Page.captureScreenshot', {
    format: 'png',
    clip: c,
    captureBeyondViewport: true,
  });
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  return c;
}

// ───────────────────────── loopback server for the showcase build

function serve(dir) {
  const base = resolve(dir);
  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
  };
  const server = createServer(async (req, res) => {
    let file = resolve(base, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(base + sep)) file = join(base, 'index.html');
    let body;
    try {
      body = await readFile(file);
    } catch {
      file = join(base, 'index.html');
      body = await readFile(file);
    }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  });
  return new Promise((ok) =>
    server.listen(0, '127.0.0.1', () =>
      ok({ url: `http://127.0.0.1:${server.address().port}`, server }),
    ),
  );
}

// ───────────────────────── commands

async function capture(out) {
  const showcase = join(root, 'apps/web/dist-showcase');
  if (!existsSync(join(showcase, 'index.html'))) throw new Error('showcase build missing');
  mkdirSync(join(out, 'flex'), { recursive: true });
  mkdirSync(join(out, 'rich-menu'), { recursive: true });
  const { url, server } = await serve(showcase);
  const { page, close } = await launch();
  const log = [];
  try {
    const gallery = `${url}/dev/sally-gallery`;
    // 1. Every scenario: one card (title, template/size/validity line, bubble, lock-screen text).
    let n = 0;
    for (const [id] of SCENARIOS) {
      const st = await open(page, `${gallery}?only=${id}`, 420, 1400);
      if (st.broken.length) throw new Error(`${id}: broken images ${st.broken.join(', ')}`);
      const file = join(out, 'flex', `${String(++n).padStart(2, '0')}-${id}.png`);
      await shoot(page, await rectOf(page, 'main section'), 2, file);
      log.push(file);
    }
    // 2. Contact sheet: all 20 cards with labels.
    await open(page, gallery, 1700, 1200);
    log.push(join(out, 'contact-sheet-20-scenarios.png'));
    await shoot(page, await spanOf(page, 'main', 'main > div'), 1.5, log.at(-1), 0);
    // 3. Before/after: the production test notification, and the four-reminder comparison.
    await open(page, `${gallery}?set=compare&only=canary`, 900, 1400);
    log.push(join(out, 'before-after-production-test.png'));
    await shoot(page, await spanOf(page, 'main', 'main > div'), 2, log.at(-1), 0);
    await open(page, `${gallery}?set=compare`, 900, 1400);
    log.push(join(out, 'before-after-four-reminders.png'));
    await shoot(page, await spanOf(page, 'main', 'main > div'), 1.5, log.at(-1), 0);
    // 4. Rich Menu: current and v2 as separate full-size PNGs, then side by side.
    const v0 = join(
      root,
      '..',
      'PDA_BLISS_FLOW',
      'shared',
      'evidence',
      'rich-menu-flow-main-v0.png',
    );
    const v2 = join(root, 'assets', 'rich-menu', 'rich-menu-v2.jpg');
    const page1 = (src) =>
      `<!doctype html><html><body style="margin:0"><img id="m" src="${pathToFileURL(src).href}" width="2500" height="1686" style="display:block"></body></html>`;
    const tmp = join(tmpdir(), `flow-review-pages-${process.pid}`);
    mkdirSync(tmp, { recursive: true });
    for (const [name, src] of [
      ['rich-menu-current-ep03.png', v0],
      ['rich-menu-v2-candidate.png', v2],
    ]) {
      const f = join(tmp, `${name}.html`);
      writeFileSync(f, page1(src));
      await open(page, pathToFileURL(f).href, 2500, 1686);
      log.push(join(out, 'rich-menu', name));
      await shoot(page, { x: 0, y: 0, width: 2500, height: 1686 }, 1, log.at(-1), 0);
    }
    const sbs = join(tmp, 'side-by-side.html');
    writeFileSync(
      sbs,
      `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#0B211C;color:#F8F7F2;font:600 30px "Leelawadee UI","Segoe UI",sans-serif}
.w{display:grid;grid-template-columns:1fr 1fr;gap:40px;padding:48px}
h1{margin:48px 48px 0;font-size:40px}p{margin:8px 48px 0;color:#A5EFCB;font-size:24px;font-weight:400}
figure{margin:0}img{width:100%;display:block;border-radius:18px}figcaption{margin-top:16px}
small{display:block;font-weight:400;font-size:22px;color:#B9D8CB;margin-top:4px}
</style></head><body id="sbs"><h1>Sally Rich Menu · current vs v2 candidate</h1>
<p>Same six buttons and LIFF routes · candidate not uploaded or activated · EP05 owner review</p>
<div class="w"><figure><img src="${pathToFileURL(v0).href}"><figcaption>Current (EP03, active since stage 6)<small>richmenu-961bb231…</small></figcaption></figure>
<figure><img src="${pathToFileURL(v2).href}"><figcaption>v2 candidate<small>2500 × 1686 · 191 KB JPEG for LINE · spec hash d95cbcc832aa</small></figcaption></figure></div></body></html>`,
    );
    await open(page, pathToFileURL(sbs).href, 2600, 1100);
    log.push(join(out, 'rich-menu', 'rich-menu-side-by-side.png'));
    await shoot(page, await rectOf(page, 'body'), 1, log.at(-1), 0);
    rmSync(tmp, { recursive: true, force: true });
  } finally {
    await close();
    server.close();
  }
  for (const f of log) console.log(f);
}

async function verify(dir, shot) {
  const { page, close } = await launch();
  try {
    const st = await open(page, pathToFileURL(join(dir, 'index.html')).href, 1280, 1000);
    await shoot(page, { x: 0, y: 0, width: 1280, height: 1000 }, 1, shot, 0);
    console.log(JSON.stringify({ ...st, screenshot: shot }));
  } finally {
    await close();
  }
}

// ───────────────────────── EP05 final refinement

const MENUS = [
  ['v2', 'Emerald Luxury', 'EP05 premium candidate, unchanged'],
  ['v3', 'Ivory & Emerald', 'light ivory, white cards with depth, emerald badges'],
  ['v4', 'Sally Signature', 'soft mint and pastels, Sally peeking from the New tile'],
  ['v5', 'Premium Hybrid', 'forest frame, ivory tiles, one luxurious dark hero'],
];
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** Bubble heights (px at the given width) of premium v1 and refined, per scenario. */
async function heights(page, gallery, width) {
  const ids = SCENARIOS.map(([id]) => id).join(',');
  await open(
    page,
    `${gallery}?set=compare&base=premium&ids=${ids}&w=${width}`,
    2 * width + 200,
    1400,
  );
  const r = await page.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => { const out = {}; for (const s of document.querySelectorAll('main section[data-id]')) {
      (out[s.dataset.id] ??= []).push(Math.round(s.querySelector('.sfx-bubble').getBoundingClientRect().height)); } return out; })()`,
  });
  return r.result.value;
}

async function refine(out) {
  const showcase = join(root, 'apps/web/dist-showcase');
  if (!existsSync(join(showcase, 'index.html'))) throw new Error('showcase build missing');
  const spec = JSON.parse(readFileSync(join(root, 'assets/rich-menu/rich-menu.spec.json'), 'utf8'));
  for (const d of ['flex', 'rich-menu', 'rich-menu/mobile', 'rich-menu/tap-areas'])
    mkdirSync(join(out, d), { recursive: true });
  const { url, server } = await serve(showcase);
  const { page, close } = await launch();
  const tmp = join(tmpdir(), `flow-refine-pages-${process.pid}`);
  mkdirSync(tmp, { recursive: true });
  const log = [];
  const facts = {};
  try {
    const gallery = `${url}/dev/sally-gallery`;
    // 1. Every scenario, refined: one card each (label, template/size/validity, bubble, alt).
    let n = 0;
    for (const [id] of SCENARIOS) {
      const st = await open(page, `${gallery}?only=${id}`, 420, 1400);
      if (st.broken.length) throw new Error(`${id}: broken images ${st.broken.join(', ')}`);
      const file = join(out, 'flex', `${String(++n).padStart(2, '0')}-${id}.png`);
      await shoot(page, await rectOf(page, 'main section'), 2, file);
      log.push(file);
    }
    // 2. Contact sheets: light chat, dark chat, small phone (260 px bubble).
    for (const [name, q, w] of [
      ['contact-sheet-20-refined-light.png', '', 1700],
      ['contact-sheet-20-refined-dark.png', '?theme=dark', 1700],
      ['contact-sheet-20-refined-small-phone.png', '?w=260', 1500],
    ]) {
      await open(page, `${gallery}${q}`, w, 1200);
      log.push(join(out, name));
      await shoot(page, await spanOf(page, 'main', 'main > div'), 1.5, log.at(-1), 0);
    }
    // 3. Premium v1 (candidate 4f21ae9) → refined: the production test as a private
    //    appointment, and six key moods.
    await open(page, `${gallery}?set=compare&base=premium&ids=canary`, 900, 1400);
    log.push(join(out, 'before-after-production-test-private.png'));
    await shoot(page, await spanOf(page, 'main', 'main > div'), 2, log.at(-1), 0);
    await open(page, `${gallery}?set=compare&base=premium`, 900, 1400);
    log.push(join(out, 'before-after-premium-v1-vs-refined.png'));
    await shoot(page, await spanOf(page, 'main', 'main > div'), 1.5, log.at(-1), 0);
    facts.heights300 = await heights(page, gallery, 300);
    facts.heights260 = await heights(page, gallery, 260);

    // 4. Rich Menu candidates: full size PNG (from the LINE JPEG), tap areas, mobile.
    const jpg = (v) => join(root, 'assets', 'rich-menu', `rich-menu-${v}.jpg`);
    const fileUrl = (f) => pathToFileURL(f).href;
    const html = (name, body, css = '') => {
      const f = join(tmp, `${name}.html`);
      writeFileSync(
        f,
        `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}${css}</style></head><body>${body}</body></html>`,
      );
      return fileUrl(f);
    };
    facts.menus = [];
    for (const [v, name, note] of MENUS) {
      const src = jpg(v);
      const buf = readFileSync(src);
      const base = `rich-menu-${v}-${slug(name)}`;
      // Full size.
      await open(
        page,
        html(
          `${v}-full`,
          `<img src="${fileUrl(src)}" width="2500" height="1686" style="display:block">`,
        ),
        2500,
        1686,
      );
      log.push(join(out, 'rich-menu', `${base}.png`));
      await shoot(page, { x: 0, y: 0, width: 2500, height: 1686 }, 1, log.at(-1), 0);
      // Tap areas, drawn here from the spec (independent of the artwork renderer).
      const areas = spec.areas
        .map(
          (
            a,
          ) => `<div style="position:absolute;left:${a.bounds.x}px;top:${a.bounds.y}px;width:${a.bounds.width}px;height:${a.bounds.height}px;
  border:6px dashed #E5484D;box-sizing:border-box"><span style="position:absolute;left:14px;top:12px;background:#E5484D;color:#fff;
  font:700 44px 'Segoe UI',sans-serif;padding:6px 16px;border-radius:12px">${a.key} · ${a.label} → ${a.action.uri.replace(/^.*QPWPdFGL/, '')}</span></div>`,
        )
        .join('');
      await open(
        page,
        html(
          `${v}-areas`,
          `<div style="position:relative;width:2500px;height:1686px"><img src="${fileUrl(src)}" width="2500" height="1686" style="display:block">${areas}</div>`,
        ),
        2500,
        1686,
      );
      log.push(join(out, 'rich-menu', 'tap-areas', `${base}-tap-areas.png`));
      await shoot(page, { x: 0, y: 0, width: 2500, height: 1686 }, 1, log.at(-1), 0);
      // Mobile: a 390 pt wide phone (2× pixels) with the chat bar and the menu open.
      await open(
        page,
        html(
          `${v}-mobile`,
          `<div class="ph"><div class="top"><b>Sally</b><span>PDA BLISS FLOW</span></div>
<div class="chat"><div class="day">วันนี้</div>
<div class="msg"><div class="av"></div><p>สวัสดีค่ะ แตะเมนูด้านล่างเพื่อเปิด FLOW ได้เลยนะคะ</p></div></div>
<div class="bar"><span>⌨</span><b>${spec.chatBarText} ▾</b></div>
<img class="menu" src="${fileUrl(src)}" alt=""></div>`,
          `body{background:#E9EEF2;font-family:'Leelawadee UI','Segoe UI',sans-serif}
.ph{width:390px;height:844px;margin:24px;border-radius:44px;overflow:hidden;background:#8FA9C4;display:flex;flex-direction:column;
  box-shadow:0 0 0 10px #101418,0 30px 60px rgba(0,0,0,.35)}
.top{box-sizing:border-box;height:92px;padding:50px 18px 0;background:#F7F7F7;display:flex;gap:10px;align-items:baseline;border-bottom:1px solid #ddd}
.top b{font-size:17px}.top span{font-size:12px;color:#6b7280}
.chat{flex:1;padding:14px 12px}.day{margin:0 auto 12px;width:max-content;background:rgba(0,0,0,.18);color:#fff;font-size:11px;padding:2px 10px;border-radius:10px}
.msg{display:flex;gap:8px;align-items:flex-start}.av{width:36px;height:36px;border-radius:50%;flex:none;
  background:#F8F7F2 url(${fileUrl(join(root, 'apps/web/public/line/sally/sally-face.png'))}) center/cover}
.msg p{margin:0;background:#fff;border-radius:16px;padding:9px 12px;font-size:14px;max-width:250px}
.bar{height:44px;background:#fff;border-top:1px solid #ddd;display:flex;align-items:center;gap:12px;padding:0 14px;font-size:14px}
.bar b{flex:1;text-align:center}
.menu{width:390px;height:263px;display:block}`,
        ),
        438,
        892,
      );
      log.push(join(out, 'rich-menu', 'mobile', `${base}-mobile.png`));
      await shoot(page, { x: 0, y: 0, width: 438, height: 892 }, 2, log.at(-1), 0);
      // LINE limits, checked by the project's own validator (offline, no LINE request).
      const v8 = JSON.parse(
        execFileSync(
          process.execPath,
          [
            join(root, 'node_modules/tsx/dist/cli.mjs'),
            join(root, 'apps/api/src/cli/rich-menu.ts'),
            'validate',
            '--image',
            src,
          ],
          { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        ),
      );
      facts.menus.push({
        v,
        name,
        note,
        file: relative(root, src).replaceAll('\\', '/'),
        bytes: buf.length,
        sha256: createHash('sha256').update(buf).digest('hex'),
        format: buf[0] === 0xff && buf[1] === 0xd8 ? 'JPEG' : 'other',
        specHash: v8.specHash,
        specIssues: v8.specIssues,
        imageIssues: v8.imageIssues,
      });
    }
    // 5. All four candidates side by side (2 × 2).
    const cells = MENUS.map(
      ([v, name, note], k) =>
        `<figure><img src="${fileUrl(jpg(v))}"><figcaption>${v.toUpperCase()} · ${name}<small>${note} · ${Math.round(facts.menus[k].bytes / 1024)} KB JPEG</small></figcaption></figure>`,
    ).join('');
    await open(
      page,
      html(
        'all-four',
        `<h1>Sally Rich Menu · four candidates</h1><p>Same six buttons, tap areas and LIFF routes (spec hash ${facts.menus[0].specHash}) · none uploaded or activated · EP05 owner review</p><div class="w">${cells}</div>`,
        `body{background:#0B211C;color:#F8F7F2;font:600 30px "Leelawadee UI","Segoe UI",sans-serif;width:2600px}
.w{display:grid;grid-template-columns:1fr 1fr;gap:40px;padding:40px 48px 56px}
h1{margin:48px 48px 0;font-size:42px}p{margin:8px 48px 0;color:#A5EFCB;font-size:24px;font-weight:400}
figure{margin:0}img{width:100%;display:block;border-radius:18px}figcaption{margin-top:14px}
small{display:block;font-weight:400;font-size:22px;color:#B9D8CB;margin-top:4px}`,
      ),
      2600,
      1400,
    );
    log.push(join(out, 'rich-menu', 'rich-menu-all-four-side-by-side.png'));
    await shoot(page, await rectOf(page, 'body'), 1, log.at(-1), 0);
  } finally {
    await close();
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  writeFileSync(join(out, 'verification.json'), `${JSON.stringify(facts, null, 2)}\n`);
  for (const f of log) console.log(f);
  console.log(JSON.stringify(facts));
}

/** README with sizes, dimensions and SHA-256 of every file in the folder. */
function manifest(dir, intro) {
  const rows = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name !== 'README.txt') {
        const b = readFileSync(f);
        const dim =
          b.subarray(1, 4).toString() === 'PNG'
            ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`
            : '';
        rows.push(
          `${relative(dir, f).replaceAll('\\', '/')}  ${statSync(f).size} bytes  ${dim}  sha256 ${createHash('sha256').update(b).digest('hex')}`,
        );
      }
    }
  };
  walk(dir);
  writeFileSync(
    join(dir, 'README.txt'),
    `${readFileSync(intro, 'utf8').trimEnd()}\n\nFILES\n${rows.join('\n')}\n`,
  );
  console.log(`${rows.length} files listed`);
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'capture' && a) await capture(resolve(a));
else if (cmd === 'verify' && a && b) await verify(resolve(a), resolve(b));
else if (cmd === 'refine' && a) await refine(resolve(a));
else if (cmd === 'manifest' && a && b) manifest(resolve(a), resolve(b));
else
  throw new Error(
    'usage: capture <exportDir> | verify <reviewDir> <screenshot.png> | refine <exportDir> | manifest <dir> <intro.txt>',
  );
