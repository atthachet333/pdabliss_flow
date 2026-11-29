/**
 * Sally rich menu management (EP03). Safe by default:
 *
 *   node apps/api/dist/cli/rich-menu.js validate [--image <file>]   offline checks only
 *   node apps/api/dist/cli/rich-menu.js inspect                     read-only: default id + list
 *   node apps/api/dist/cli/rich-menu.js create --image <file> --execute --confirm=<specHash>
 *        creates the menu and uploads the image; does NOT make it the default
 *   node apps/api/dist/cli/rich-menu.js set-default <richMenuId> --execute --confirm=<richMenuId>
 *   node apps/api/dist/cli/rich-menu.js clear-default --execute --confirm=clear
 *
 * Rollback: `set-default <previous id printed by inspect>` or `clear-default`. Nothing here
 * deletes a rich menu. The channel token comes from the external secret file, never printed.
 * Each write needs separate owner authorization (docs/EP03-RICH-MENU-GUIDE.md).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSecretFile, mergeEnv } from '../config/secret-file.js';
import {
  type RichMenuSpec,
  specHash,
  toCreateBody,
  validateRichMenuImage,
  validateRichMenuSpec,
} from '../line/rich-menu.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const SPEC = resolve(ROOT, 'assets/rich-menu/rich-menu.spec.json');

function arg(name: string): string | undefined {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  if (a) return a.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function api(
  token: string,
  method: string,
  url: string,
  body?: string | Uint8Array<ArrayBuffer>,
  type?: string,
) {
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(type ? { 'content-type': type } : {}) },
    ...(body ? { body } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* empty body */
  }
  return { status: res.status, json };
}

async function main(): Promise<number> {
  const [cmd, target] = process.argv.slice(2);
  const env = mergeEnv(loadSecretFile({ projectRoot: ROOT }).values, process.env, '');
  const liffId = env.LINE_LIFF_ID ?? '2012804685-QPWPdFGL';
  const spec = JSON.parse(readFileSync(SPEC, 'utf8')) as RichMenuSpec;
  const hash = specHash(spec);
  const issues = validateRichMenuSpec(spec, liffId);
  const execute = process.argv.includes('--execute');
  const confirm = arg('confirm');

  if (cmd === 'validate' || !cmd) {
    const image = arg('image');
    const imageIssues = image
      ? validateRichMenuImage(readFileSync(image), spec)
      : ['no --image given (artwork not checked)'];
    console.log(
      JSON.stringify(
        { spec: SPEC.replace(ROOT, '.'), specHash: hash, specIssues: issues, imageIssues },
        null,
        2,
      ),
    );
    return issues.length || (image && imageIssues.length) ? 1 : 0;
  }
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) {
    console.error('rich-menu: LINE_CHANNEL_ACCESS_TOKEN is not configured');
    return 2;
  }
  if (cmd === 'inspect') {
    const def = await api(token, 'GET', 'https://api.line.me/v2/bot/user/all/richmenu');
    const list = await api(token, 'GET', 'https://api.line.me/v2/bot/richmenu/list');
    const menus = (
      (
        list.json as {
          richmenus?: {
            richMenuId: string;
            name: string;
            size: unknown;
            chatBarText: string;
            areas: unknown[];
          }[];
        }
      )?.richmenus ?? []
    ).map((m) => ({
      richMenuId: m.richMenuId,
      name: m.name,
      size: m.size,
      chatBarText: m.chatBarText,
      areas: m.areas.length,
    }));
    console.log(
      JSON.stringify(
        {
          defaultRichMenuId:
            def.status === 200 ? (def.json as { richMenuId: string }).richMenuId : null,
          defaultStatus: def.status,
          listStatus: list.status,
          menus,
        },
        null,
        2,
      ),
    );
    return def.status === 200 || def.status === 404 ? 0 : 1;
  }
  if (!execute) {
    console.error('rich-menu: write commands need --execute and --confirm (owner authorization)');
    return 2;
  }
  if (cmd === 'create') {
    const image = arg('image');
    if (issues.length) return (console.error(`rich-menu: spec invalid: ${issues.join('; ')}`), 1);
    if (confirm !== hash)
      return (console.error(`rich-menu: --confirm must equal the spec hash ${hash}`), 2);
    if (!image) return (console.error('rich-menu: --image is required'), 2);
    const buf = readFileSync(image);
    const imgIssues = validateRichMenuImage(buf, spec);
    if (imgIssues.length)
      return (console.error(`rich-menu: image invalid: ${imgIssues.join('; ')}`), 1);
    const created = await api(
      token,
      'POST',
      'https://api.line.me/v2/bot/richmenu',
      JSON.stringify(toCreateBody(spec)),
      'application/json',
    );
    if (created.status !== 200)
      return (console.error(`rich-menu: create failed (HTTP ${created.status})`), 1);
    const id = (created.json as { richMenuId: string }).richMenuId;
    const up = await api(
      token,
      'POST',
      `https://api-data.line.me/v2/bot/richmenu/${encodeURIComponent(id)}/content`,
      buf,
      image.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
    );
    console.log(
      JSON.stringify({ richMenuId: id, imageUpload: up.status, isDefault: false }, null, 2),
    );
    return up.status === 200 ? 0 : 1;
  }
  if (cmd === 'set-default') {
    if (!target || confirm !== target)
      return (console.error('rich-menu: --confirm must repeat the rich menu id'), 2);
    const r = await api(
      token,
      'POST',
      `https://api.line.me/v2/bot/user/all/richmenu/${encodeURIComponent(target)}`,
    );
    console.log(JSON.stringify({ setDefault: target, status: r.status }));
    return r.status === 200 ? 0 : 1;
  }
  if (cmd === 'clear-default') {
    if (confirm !== 'clear') return (console.error('rich-menu: --confirm=clear is required'), 2);
    const r = await api(token, 'DELETE', 'https://api.line.me/v2/bot/user/all/richmenu');
    console.log(JSON.stringify({ clearDefault: true, status: r.status }));
    return r.status === 200 ? 0 : 1;
  }
  console.error('usage: rich-menu validate|inspect|create|set-default|clear-default');
  return 2;
}

void main().then((code) => process.exit(code));
