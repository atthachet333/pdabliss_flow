#!/usr/bin/env node
/**
 * EP05 Sally preview capture — screenshots of the dev-only /dev/sally-gallery (showcase build).
 * Nothing is sent to LINE; images are SIMULATED renderings of the exact payloads.
 *
 *   npm run build:showcase -w @flow/web
 *   (serve apps/web/dist-showcase on a loopback port)
 *   node scripts/sally-preview.mjs http://127.0.0.1:<port> <outDir> [view ...]
 *
 * Views: light, dark, small, compare, or only:<scenario-id>.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renderUrl } from './lib-chrome.mjs';

const [base, outArg, ...wanted] = process.argv.slice(2);
const out = outArg ? resolve(outArg) : '';
if (!base || !outArg) throw new Error('usage: sally-preview.mjs <baseUrl> <outDir> [view ...]');
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('loopback base URL only');
mkdirSync(out, { recursive: true });
const VIEWS = {
  light: { q: '', w: 1700, h: 3900 },
  dark: { q: '?theme=dark', w: 1700, h: 3900 },
  small: { q: '?w=260', w: 1520, h: 3900 },
  compare: { q: '?set=compare', w: 760, h: 3300 },
};
for (const v of wanted.length ? wanted : Object.keys(VIEWS)) {
  const only = v.startsWith('only:') ? v.slice(5) : null;
  const spec = only ? { q: `?only=${only}`, w: 380, h: 1000 } : VIEWS[v];
  if (!spec) throw new Error(`unknown view ${v}`);
  const file = join(out, `sally-${only ?? v}.png`);
  renderUrl(`${base}/dev/sally-gallery${spec.q}`, file, spec.w, spec.h, { waitMs: 8000 });
  console.log(file);
}
