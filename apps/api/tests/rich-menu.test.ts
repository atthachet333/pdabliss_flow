import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  imageInfo,
  type RichMenuSpec,
  toCreateBody,
  validateRichMenuImage,
  validateRichMenuSpec,
} from '../src/line/rich-menu.js';

const LIFF = '2012804685-QPWPdFGL';
const spec = JSON.parse(
  readFileSync(new URL('../../../assets/rich-menu/rich-menu.spec.json', import.meta.url), 'utf8'),
) as RichMenuSpec;

function png(w: number, h: number, bytes = 64): Uint8Array {
  const b = Buffer.alloc(bytes);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

describe('Sally rich menu (six actions)', () => {
  it('the committed spec is valid: six https LIFF deep links covering 2500×1686 exactly', () => {
    assert.deepEqual(validateRichMenuSpec(spec, LIFF), []);
    const routes = spec.areas.map((a) =>
      new URL(a.action.uri as string).pathname.split('/').slice(2).join('/'),
    );
    assert.deepEqual(routes, [
      'today',
      'appointments/new',
      'calendar',
      'groups',
      'history',
      'settings',
    ]);
    const body = toCreateBody(spec);
    assert.ok(!JSON.stringify(body).includes('"key"'), 'FLOW-only fields are not sent to LINE');
  });

  it('rejects temporary tunnel hosts, wrong LIFF ids, overlaps, gaps and bad sizes', () => {
    const clone = () => structuredClone(spec);
    const tunnel = clone();
    (tunnel.areas[0] as RichMenuSpec['areas'][number]).action.uri =
      'https://abc.trycloudflare.com/today';
    assert.ok(validateRichMenuSpec(tunnel, LIFF).some((i) => i.includes('liff.line.me')));
    assert.ok(validateRichMenuSpec(spec, '1111111111-AAAAAAAA').some((i) => i.includes('LIFF id')));
    const overlap = clone();
    (overlap.areas[1] as RichMenuSpec['areas'][number]).bounds.x = 800;
    assert.ok(
      validateRichMenuSpec(overlap, LIFF).some(
        (i) => i.includes('overlap') || i.includes('outside'),
      ),
    );
    const five = clone();
    five.areas.pop();
    assert.ok(validateRichMenuSpec(five, LIFF).some((i) => i.includes('six')));
    const narrow = clone();
    narrow.size = { width: 2500, height: 2000 };
    assert.ok(validateRichMenuSpec(narrow, LIFF).some((i) => i.includes('aspect')));
  });

  it('artwork must be PNG/JPEG, exactly the spec size and at most 1 MB', () => {
    assert.deepEqual(imageInfo(png(2500, 1686)), { type: 'png', width: 2500, height: 1686 });
    assert.deepEqual(validateRichMenuImage(png(2500, 1686), spec), []);
    assert.ok(validateRichMenuImage(png(1200, 810), spec)[0]?.includes('1200×810'));
    assert.ok(
      validateRichMenuImage(png(2500, 1686, 1024 * 1024 + 1), spec)[0]?.includes('max 1 MB'),
    );
    assert.deepEqual(validateRichMenuImage(new Uint8Array([1, 2, 3]), spec), [
      'image must be PNG or JPEG',
    ]);
  });
});
