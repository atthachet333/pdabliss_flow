/** EP05 Sally premium redesign: template selection by actual timing, payload rules, assets. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildSallyMessage,
  SALLY_ART,
  SALLY_FLEX_MAX_BYTES,
  SALLY_ICONS,
  SALLY_MOODS,
  SALLY_TEMPLATE_IDS,
  type SallyMessageInput,
  type SallyTemplateId,
  selectReminderTemplate,
  sallyIconPath,
  validateSallyMessage,
  zonedLocalToUtc,
} from '../src/index.js';

const TZ = 'Asia/Bangkok';
const at = (d: string, t: string) => zonedLocalToUtc(d, t, TZ);
const sel = (o: Partial<Parameters<typeof selectReminderTemplate>[0]>) =>
  selectReminderTemplate({
    kind: 'EVENT',
    category: 'business',
    ruleKind: 'RELATIVE',
    offsetMinutes: 60,
    dayOffset: null,
    localTime: null,
    ...o,
  });

describe('EP05 template selection follows the rule and the actual timing', () => {
  it('relative reminders: urgency is proportional to the time left', () => {
    assert.equal(sel({ offsetMinutes: 0 }), 'at-time');
    assert.equal(sel({ offsetMinutes: 3 }), 'urgent');
    assert.equal(sel({ offsetMinutes: 5 }), 'urgent');
    assert.equal(sel({ offsetMinutes: 10 }), 'approaching', '10 minutes is not an emergency');
    assert.equal(sel({ offsetMinutes: 30 }), 'approaching');
    assert.equal(sel({ offsetMinutes: 60 }), 'countdown');
    assert.equal(sel({ offsetMinutes: 60, category: 'urgent' }), 'urgent');
    assert.equal(sel({ offsetMinutes: 0, category: 'urgent' }), 'urgent');
  });

  it('the production canary case: a same-day 18:30 reminder for an 18:40 appointment is "approaching"', () => {
    const start = at('2026-12-03', '18:40');
    const cal = (localTime: string, extra = {}) =>
      sel({
        ruleKind: 'CALENDAR',
        offsetMinutes: null,
        dayOffset: 0,
        localTime,
        start,
        fireAt: at('2026-12-03', localTime),
        allDay: false,
        ...extra,
      });
    assert.equal(cal('18:30'), 'approaching');
    assert.equal(cal('18:38'), 'urgent');
    assert.equal(cal('18:40'), 'at-time');
    assert.equal(cal('17:00'), 'countdown');
    assert.equal(cal('06:00'), 'morning', 'early-day reminders stay the morning summary');
    assert.equal(cal('18:30', { allDay: true }), 'morning', 'all-day items have no start time');
    // Without timing (EP03 callers) the rule alone decides, as before.
    assert.equal(
      sel({ ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: 0, localTime: '18:30' }),
      'morning',
    );
    assert.equal(
      sel({
        ruleKind: 'CALENDAR',
        offsetMinutes: null,
        dayOffset: -1,
        localTime: '18:00',
        start,
        fireAt: at('2026-12-02', '18:00'),
      }),
      'previous-day',
    );
    assert.equal(
      sel({ kind: 'BILL', ruleKind: 'CALENDAR', dayOffset: 0, start, fireAt: start }),
      'bill-due',
    );
  });
});

const base: SallyMessageInput = {
  template: 'approaching',
  policy: 'FULL',
  kind: 'EVENT',
  category: 'business',
  title: 'ทดสอบระบบแจ้งเตือน Sally',
  allDay: false,
  localDate: '2026-12-03',
  start: at('2026-12-03', '18:40'),
  timeZone: TZ,
  location: 'ห้องประชุม 2',
  workspaceLabel: 'ทีมขาย',
  amount: null,
  dayOffset: 0,
  now: at('2026-12-03', '18:30'),
  detailUri: 'https://liff.line.me/2012804685-QPWPdFGL/appointments/x',
  assetBaseUrl: 'https://flow.pdabliss.com',
};
const json = (m: unknown) => JSON.stringify(m);

describe('EP05 premium Flex payloads', () => {
  it('the canary appointment now says how long is left, from the real send time', () => {
    const m = buildSallyMessage(base);
    assert.deepEqual(validateSallyMessage(m), []);
    assert.ok(json(m).includes('"text":"10 นาที"'));
    assert.ok(m.altText.startsWith('[FLOW] อีก 10 นาที · ทดสอบระบบแจ้งเตือน Sally'));
    assert.ok(!json(m).includes('นัดหมายวันนี้'));
  });

  it('refinement: the countdown and the start time each appear once in the bubble', () => {
    const body = json(buildSallyMessage(base).contents);
    const count = (s: string) => body.split(s).length - 1;
    assert.equal(count('10 นาที'), 1, 'countdown only in the header');
    assert.equal(count('18:40'), 1, 'start time only in the header');
    assert.match(body, /"text":"เริ่ม 18:40 น\. · [^"]+ 3 ธ\.ค\."/, 'one compact "when" line');
    assert.ok(!body.includes('2569'), 'no year for this year’s appointments');
  });

  it('refinement: a private appointment shows its own category and no workspace', () => {
    const m = buildSallyMessage({ ...base, category: 'personal', workspaceLabel: null });
    const s = json(m);
    assert.ok(s.includes('"text":"ส่วนตัว"'), 'personal category eyebrow');
    assert.ok(!s.includes('งานบริษัท') && !s.includes('icon-people'), 'no company or group');
    assert.deepEqual(validateSallyMessage(m), []);
  });

  it('refinement: each mood has an intentional pose; groups show the whole car', () => {
    const poses = new Set(Object.values(SALLY_MOODS).map((m) => m.art));
    assert.ok(poses.size >= 6, `poses ${[...poses].join(', ')}`);
    assert.equal(SALLY_MOODS.urgent.art, 'alert');
    assert.equal(SALLY_MOODS.evening.art, 'calm');
    assert.equal(SALLY_MOODS.morning.art, 'portrait');
    assert.equal(SALLY_MOODS.bill.art, 'thoughtful');
    const img = (m: ReturnType<typeof buildSallyMessage>) =>
      (json(m).match(/sally-[a-z]+\.png/) ?? [])[0];
    assert.equal(img(buildSallyMessage(base)), 'sally-attentive.png');
    assert.equal(img(buildSallyMessage({ ...base, audience: 'group' })), 'sally-car.png');
    assert.equal(
      img(buildSallyMessage({ ...base, audience: 'group', policy: 'PRIVACY_SAFE' })),
      'sally-attentive.png',
      'privacy-safe group messages look like any private message',
    );
  });

  it('every template, policy and audience is valid, within size, and uses only approved https assets', () => {
    for (const t of SALLY_TEMPLATE_IDS as readonly SallyTemplateId[])
      for (const policy of ['FULL', 'PRIVACY_SAFE'] as const)
        for (const audience of ['private', 'group'] as const)
          for (const assetBaseUrl of ['https://flow.pdabliss.com', null]) {
            const m = buildSallyMessage({
              ...base,
              template: t,
              policy,
              audience,
              assetBaseUrl,
              title: 'Quarterly Business Review กับพาร์ทเนอร์ 🇯🇵 '.repeat(4),
              ...(t === 'bill-due' ? { kind: 'BILL', amount: '1290.00' } : {}),
              ...(t === 'previous-day' ? { dayOffset: -1 } : {}),
            });
            const where = `${t}/${policy}/${audience}/${assetBaseUrl ? 'img' : 'text'}`;
            assert.deepEqual(validateSallyMessage(m), [], where);
            const s = json(m);
            assert.ok(new TextEncoder().encode(s).length <= SALLY_FLEX_MAX_BYTES, where);
            for (const u of s.match(/"url":"[^"]+"/g) ?? [])
              assert.match(
                u,
                /^"url":"https:\/\/flow\.pdabliss\.com\/line\/sally\/[a-z-]+\.png"$/,
                where,
              );
            if (!assetBaseUrl)
              assert.ok(!s.includes('"url"'), `${where}: no images without an origin`);
            assert.ok(!s.includes('postback'), where);
          }
  });

  it('group context appears only with FULL policy; privacy-safe group messages reveal nothing', () => {
    const full = json(buildSallyMessage({ ...base, audience: 'group' }));
    assert.ok(full.includes('แจ้งในกลุ่ม') && full.includes('ทีมขาย'));
    const safe = json(
      buildSallyMessage({
        ...base,
        audience: 'group',
        policy: 'PRIVACY_SAFE',
        title: 'พบแพทย์',
        location: 'คลินิก',
      }),
    );
    for (const s of ['ทีมขาย', 'พบแพทย์', 'คลินิก', 'แจ้งในกลุ่ม', 'ประชุม'])
      assert.ok(!safe.includes(s), `privacy-safe group leaked ${s}`);
  });

  it('long titles are clamped to three lines; the hero value never wraps', () => {
    const m = buildSallyMessage({ ...base, title: 'ก'.repeat(300) });
    const s = json(m);
    assert.ok(s.includes('"maxLines":3'));
    assert.ok(s.includes('"adjustMode":"shrink-to-fit"'));
  });

  it('every bubble block has an explicit background (stable in LINE dark appearance)', () => {
    const m = buildSallyMessage(base);
    assert.ok(m.contents.styles.body.backgroundColor && m.contents.styles.footer.backgroundColor);
  });

  it('the validator rejects unsupported constructs', () => {
    const icon = { type: 'icon', url: 'https://flow.pdabliss.com/line/sally/icon-pin-emerald.png' };
    const bad = (body: unknown) =>
      validateSallyMessage({ type: 'flex', altText: 'x', contents: { type: 'bubble', body } });
    assert.ok(
      bad({ type: 'box', layout: 'vertical', contents: [icon] }).some((i) =>
        i.includes('baseline'),
      ),
    );
    assert.ok(
      bad({
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'text', text: 'x', adjustMode: 'shrink-to-fit' }],
      }).some((i) => i.includes('adjustMode')),
    );
    assert.ok(
      bad({
        type: 'box',
        layout: 'vertical',
        background: { type: 'radial' },
        contents: [{ type: 'text', text: 'x' }],
      }).some((i) => i.includes('linearGradient')),
    );
    assert.ok(
      bad({
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'image', url: 'http://x/y.png' }],
      }).some((i) => i.includes('https PNG')),
    );
    assert.ok(
      bad({
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'text', text: 'x', color: 'red' }],
      }).some((i) => i.includes('hex')),
    );
    assert.ok(
      bad({
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'text', text: 'x', contents: [{ type: 'text', text: 'y' }] }],
      }).some((i) => i.includes('only spans')),
    );
    assert.ok(
      bad({
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'text', text: 'x', contents: [{ type: 'span', text: ' ' }] }],
      }).some((i) => i.includes('empty span')),
    );
    assert.ok(
      bad({
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'text', text: 'x', margin: '12px' }],
      }).some((i) => i.includes('margin')),
    );
  });
});

describe('EP05 Sally assets exist and fit LINE limits', () => {
  const pub = resolve(dirname(fileURLToPath(import.meta.url)), '../../../apps/web/public');
  const png = (p: string) => {
    const b = readFileSync(join(pub, p));
    assert.equal(b.subarray(1, 4).toString(), 'PNG', p);
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
  };
  it('every Sally pose and every icon tone used by a mood is a small https-servable PNG', () => {
    for (const pose of Object.values(SALLY_ART)) {
      const i = png(pose.path);
      const [rw, rh] = pose.ratio.split(':').map(Number);
      assert.ok(i.w === 360 && Math.abs(i.h - (360 * rh!) / rw!) < 1, pose.path);
      assert.ok(i.bytes < 300_000, pose.path);
      // Colour type 6 (RGBA): the pose is transparent, so it stands on any header colour.
      assert.equal(readFileSync(join(pub, pose.path))[25], 6, `${pose.path} has alpha`);
    }
    const tones = new Set(Object.values(SALLY_MOODS).map((m) => m.icon));
    for (const icon of SALLY_ICONS)
      for (const tone of tones) {
        const p = sallyIconPath(icon, tone);
        assert.ok(existsSync(join(pub, p)), p);
        assert.ok(png(p).bytes < 10_000, p);
      }
  });
});
