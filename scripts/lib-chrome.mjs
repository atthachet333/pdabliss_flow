/**
 * Headless Chrome rendering for EP05 asset and preview scripts (loopback/file only; no network).
 * On Windows chrome.exe may return before the screenshot is written, so every render gets its
 * own page and profile and the PNG is accepted only once it exists with a stable size.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = [
  process.env.FLOW_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => p && existsSync(p));
if (!CHROME) throw new Error('Chrome or Edge is required (set FLOW_CHROME).');

/** Renders an HTML document to a PNG of exactly width × height CSS pixels. */
let seq = 0;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function renderPng(html, file, width, height, opts = {}) {
  return renderUrl(null, file, width, height, { ...opts, html });
}

/** Screenshot of a URL (or of `opts.html`) at exactly width × height CSS pixels. */
export function renderUrl(
  url,
  file,
  width,
  height,
  { transparent = false, html = null, waitMs = 0 } = {},
) {
  const dir = join(tmpdir(), `flow-sally-${process.pid}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  let target = url;
  if (html !== null) {
    const page = join(dir, 'page.html');
    writeFileSync(page, html);
    target = pathToFileURL(page).href;
  }
  rmSync(file, { force: true });
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    `--user-data-dir=${join(dir, 'profile')}`,
    '--force-device-scale-factor=1',
    `--window-size=${width},${height}`,
    `--screenshot=${file}`,
    ...(transparent ? ['--default-background-color=00000000'] : []),
    ...(waitMs ? [`--virtual-time-budget=${waitMs}`] : []),
    target,
  ];
  execFileSync(CHROME, args, { stdio: 'pipe', timeout: 60_000 });
  let last = -1;
  for (let i = 0; i < 300; i++) {
    const size = existsSync(file) ? statSync(file).size : -1;
    if (size > 0 && size === last) break;
    last = size;
    sleep(200);
  }
  if (!existsSync(file)) throw new Error(`render failed: ${file}`);
  // PNG: check the exact pixel size (JPEG — chosen by a .jpg extension — is checked by the caller).
  const b = readFileSync(file);
  if (b[0] === 0x89 && (b.readUInt32BE(16) !== width || b.readUInt32BE(20) !== height))
    throw new Error(`unexpected size for ${file}`);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // the browser may still hold the profile for a moment; the temp folder is harmless
  }
}
