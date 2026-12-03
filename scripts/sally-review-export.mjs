#!/usr/bin/env node
/**
 * EP05 Sally review export — portable PNG previews for the owner (synthetic data, nothing sent).
 *
 *   node scripts/sally-review-export.mjs capture <exportDir>     (needs the showcase build:
 *                                                                npm run build:showcase -w @flow/web)
 *   node scripts/sally-review-export.mjs verify  <extractedReviewDir> <screenshot.png>
 *
 * Drives headless Chrome through the DevTools protocol (loopback only) so every Flex card is an
 * exact element crop at 2× pixel density. The dev-only /dev/sally-gallery is served from
 * apps/web/dist-showcase by a loopback server inside this process; it renders the REAL
 * selectReminderTemplate → buildSallyMessage → validateSallyMessage output with synthetic data.
 * No network request leaves the machine; LINE is never contacted.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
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

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'capture' && a) await capture(resolve(a));
else if (cmd === 'verify' && a && b) await verify(resolve(a), resolve(b));
else throw new Error('usage: capture <exportDir> | verify <reviewDir> <screenshot.png>');
