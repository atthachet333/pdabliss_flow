import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSallyMessage,
  calculateReminders,
  decideQuota,
  nextRetryAt,
  quotaMonthKey,
  quotaWarningLevel,
  SALLY_TEMPLATE_IDS,
  selectReminderTemplate,
  validateSallyMessage,
  type QuotaLedger,
  type SallyMessageInput,
  type SallyTemplateId,
} from '../src/index.js';

const now = new Date('2026-11-29T12:00:00Z');
const fresh = (over: Partial<QuotaLedger> = {}): QuotaLedger => ({
  providerLimit: 300,
  providerType: 'limited',
  providerUsed: 0,
  providerReadAt: now,
  reserved: 0,
  committedSinceRead: 0,
  exhaustedAt: null,
  ...over,
});

describe('retry policy', () => {
  it('exponential backoff with bounded jitter, attempt budget and deadline', () => {
    const deadline = new Date(now.getTime() + 10 * 60_000);
    const d = (a: number, r = 0) =>
      (nextRetryAt(a, now, deadline, undefined, null, () => r)?.getTime() ?? NaN) - now.getTime();
    assert.equal(d(1), 10_500); // 15 s × 0.7 fixed share, no jitter
    assert.equal(d(1, 1), 15_000);
    assert.equal(d(2), 21_000);
    assert.equal(d(3, 1), 60_000);
    assert.equal(nextRetryAt(4, now, deadline), null, 'budget spent');
    assert.equal(
      nextRetryAt(1, now, new Date(now.getTime() + 1000)),
      null,
      'never past the deadline',
    );
    assert.equal(
      d(1) < nextRetryAt(1, now, deadline, undefined, 30_000)!.getTime() - now.getTime(),
      true,
      'Retry-After wins',
    );
  });
});

describe('quota decisions (fail closed)', () => {
  it('zero, exact boundary, reservations, stale, unavailable, exhausted, unlimited', () => {
    assert.equal(decideQuota(fresh({ providerUsed: 299 }), 1, now).ok, true, 'exact boundary');
    assert.equal(decideQuota(fresh({ providerUsed: 300 }), 1, now).ok, false, 'zero left');
    assert.equal(
      decideQuota(fresh({ providerUsed: 298, reserved: 1, committedSinceRead: 1 }), 1, now).ok,
      false,
    );
    assert.deepEqual(
      decideQuota(fresh({ providerReadAt: new Date(now.getTime() - 16 * 60_000) }), 1, now),
      {
        ok: false,
        reason: 'quota-stale',
        available: null,
      },
    );
    assert.equal(decideQuota(null, 1, now).ok, false);
    assert.equal(decideQuota(fresh({ exhaustedAt: now }), 1, now).ok, false);
    assert.equal(
      decideQuota(fresh({ providerType: 'none', providerLimit: null }), 50, now).ok,
      true,
    );
    assert.equal(
      decideQuota(fresh({ providerUsed: 290 }), 5, now, { safetyReserve: 6 }).ok,
      false,
      'safety reserve kept',
    );
  });
  it('warning thresholds 70 / 90 / 100 and monthly rollover in Asia/Bangkok', () => {
    assert.deepEqual(
      [
        quotaWarningLevel(209, 300),
        quotaWarningLevel(210, 300),
        quotaWarningLevel(270, 300),
        quotaWarningLevel(300, 300),
      ],
      [null, 70, 90, 100],
    );
    assert.equal(quotaWarningLevel(null, 300), null);
    assert.equal(quotaMonthKey(new Date('2026-11-30T16:59:59Z')), '2026-11');
    assert.equal(quotaMonthKey(new Date('2026-11-30T17:00:00Z')), '2026-12', 'Bangkok midnight');
  });
});

describe('reminder time semantics (Asia/Bangkok)', () => {
  const rules = [
    { kind: 'CALENDAR' as const, dayOffset: -1, localTime: '06:00', enabled: true },
    { kind: 'CALENDAR' as const, dayOffset: 0, localTime: '06:00', enabled: true },
    { kind: 'RELATIVE' as const, offsetMinutes: 60, enabled: true },
  ];
  const at = (localTime: string, localDate = '2026-11-30') =>
    calculateReminders(
      { allDay: false, localDate, localTime, timeZone: 'Asia/Bangkok' },
      rules,
      new Date('2026-11-01T00:00:00Z'),
    ).reminders.map((r) => r.fireAt?.toISOString());
  it('10:00 on 30 Nov: previous day 06:00, same day 06:00, one hour before; reschedule moves only the relative one', () => {
    assert.deepEqual(at('10:00'), [
      '2026-11-28T23:00:00.000Z',
      '2026-11-29T23:00:00.000Z',
      '2026-11-30T02:00:00.000Z',
    ]);
    assert.deepEqual(at('13:00'), [
      '2026-11-28T23:00:00.000Z',
      '2026-11-29T23:00:00.000Z',
      '2026-11-30T05:00:00.000Z',
    ]);
  });
  it('midnight, month-end and leap-day dates stay on the local calendar', () => {
    const midnight = calculateReminders(
      { allDay: false, localDate: '2026-12-01', localTime: '00:30', timeZone: 'Asia/Bangkok' },
      [
        { kind: 'RELATIVE', offsetMinutes: 60, enabled: true },
        { kind: 'CALENDAR', dayOffset: -1, localTime: '21:00', enabled: true },
        { kind: 'CALENDAR', dayOffset: 0, localTime: '06:00', enabled: true },
      ],
      new Date('2026-11-01T00:00:00Z'),
    );
    assert.equal(
      midnight.reminders[0]?.fireAt?.toISOString(),
      '2026-11-30T16:30:00.000Z',
      '23:30 the evening before',
    );
    assert.equal(
      midnight.reminders[1]?.fireAt?.toISOString(),
      '2026-11-30T14:00:00.000Z',
      'previous day = 30 Nov',
    );
    assert.equal(
      midnight.reminders[2]?.issue,
      'after-start',
      'a fixed time after the start is rejected, never reinterpreted',
    );
    const leap = at('09:00', '2028-02-29');
    assert.equal(leap[0], '2028-02-27T23:00:00.000Z', 'previous day of 29 Feb is 28 Feb');
    assert.equal(leap[2], '2028-02-29T01:00:00.000Z');
    const allDay = calculateReminders(
      { allDay: true, localDate: '2026-12-31', localTime: null, timeZone: 'Asia/Bangkok' },
      [{ kind: 'RELATIVE', offsetMinutes: 0, enabled: true }],
      new Date('2026-11-01T00:00:00Z'),
    );
    assert.equal(
      allDay.reminders[0]?.fireAt?.toISOString(),
      '2026-12-31T01:00:00.000Z',
      'all-day anchor 08:00 local',
    );
    const dup = calculateReminders(
      { allDay: false, localDate: '2026-12-10', localTime: '10:00', timeZone: 'Asia/Bangkok' },
      [
        { kind: 'RELATIVE', offsetMinutes: 60, enabled: true },
        { kind: 'RELATIVE', offsetMinutes: 60, enabled: true },
      ],
      new Date('2026-11-01T00:00:00Z'),
    );
    assert.deepEqual(
      dup.reminders.map((r) => r.status),
      ['SCHEDULED', 'DUPLICATE'],
      'one delivery per instant',
    );
  });
});

const base: SallyMessageInput = {
  template: 'countdown',
  policy: 'FULL',
  kind: 'EVENT',
  category: 'business',
  title: 'ประชุมลูกค้า ABC',
  allDay: false,
  localDate: '2026-11-30',
  start: new Date('2026-11-30T03:00:00Z'),
  timeZone: 'Asia/Bangkok',
  location: 'อาคาร 2',
  workspaceLabel: 'บริษัท',
  amount: null,
  dayOffset: null,
  now: new Date('2026-11-30T02:00:00Z'),
  detailUri: 'https://liff.line.me/2012804685-QPWPdFGL/appointments/x',
  assetBaseUrl: 'https://flow.pdabliss.com',
};

describe('Sally Flex family (RD07)', () => {
  it('selects six distinct families from the rule and the item kind', () => {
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
    assert.deepEqual(
      [
        sel({ ruleKind: 'CALENDAR', dayOffset: -1, localTime: '18:00' }),
        sel({ ruleKind: 'CALENDAR', dayOffset: 0, localTime: '06:00' }),
        sel({}),
        sel({ offsetMinutes: 0 }),
        sel({ offsetMinutes: 5 }),
        sel({ kind: 'BILL' }),
      ],
      ['previous-day', 'morning', 'countdown', 'at-time', 'urgent', 'bill-due'],
    );
  });

  it('every template is valid, differs in layout (not only colour) and uses only https URI actions', () => {
    const shapes = new Set<string>();
    for (const t of SALLY_TEMPLATE_IDS as readonly SallyTemplateId[]) {
      const m = buildSallyMessage({
        ...base,
        template: t,
        ...(t === 'bill-due' ? { kind: 'BILL', amount: '1250.50' } : {}),
        ...(t === 'previous-day' ? { dayOffset: -1 } : {}),
      });
      assert.deepEqual(validateSallyMessage(m), [], t);
      const json = JSON.stringify(m);
      assert.ok(!json.includes('postback'));
      const shape = JSON.stringify(m.contents.body, (k, v) =>
        k === 'text' || k === 'color' || k === 'backgroundColor' ? undefined : v,
      );
      shapes.add(shape);
      assert.ok(m.altText.startsWith('[FLOW]') && m.altText.length <= 400);
    }
    assert.ok(shapes.size >= 6, `layouts must differ (${shapes.size})`);
  });

  it('uses calculated countdown text and bill wording', () => {
    assert.ok(JSON.stringify(buildSallyMessage(base)).includes('อีก 1 ชั่วโมงจะถึงเวลานัดแล้วค่ะ'));
    const late = buildSallyMessage({ ...base, now: new Date('2026-11-30T02:03:00Z') });
    assert.ok(JSON.stringify(late).includes('อีก 57 นาที'), 'countdown from the real send time');
    const bill = JSON.stringify(
      buildSallyMessage({
        ...base,
        template: 'bill-due',
        kind: 'BILL',
        amount: '1250.50',
        dayOffset: 0,
      }),
    );
    assert.ok(
      bill.includes('วันนี้ถึงกำหนดชำระแล้วนะคะ') &&
        bill.includes('1,250.50 บาท') &&
        !bill.includes('นัด '),
    );
  });

  it('privacy-safe rendering never reveals title, location, workspace, amount or that it is a bill', () => {
    for (const t of SALLY_TEMPLATE_IDS as readonly SallyTemplateId[]) {
      const m = buildSallyMessage({
        ...base,
        template: t,
        policy: 'PRIVACY_SAFE',
        kind: t === 'bill-due' ? 'BILL' : 'EVENT',
        amount: '999.00',
        title: 'ตรวจสุขภาพลับ',
        location: 'คลินิก X',
        workspaceLabel: 'ครอบครัว',
      });
      const json = JSON.stringify(m);
      for (const secret of ['ตรวจสุขภาพลับ', 'คลินิก X', 'ครอบครัว', '999', 'ชำระ'])
        assert.ok(!json.includes(secret), `${t} leaked ${secret}`);
      assert.deepEqual(validateSallyMessage(m), []);
    }
  });

  it('rejects unsafe payloads (http links, postbacks, oversize)', () => {
    const m = buildSallyMessage(base) as unknown as {
      contents: { footer: { contents: { action: Record<string, string> }[] } };
    };
    m.contents.footer.contents[0]!.action = { type: 'postback', label: 'x', data: 'pay' };
    assert.ok(validateSallyMessage(m).some((i) => i.includes('only uri')));
    assert.ok(
      validateSallyMessage(buildSallyMessage({ ...base, detailUri: 'http://x' })).some((i) =>
        i.includes('https'),
      ),
    );
    assert.ok(
      validateSallyMessage(buildSallyMessage({ ...base, title: 'ก'.repeat(12_000) })).includes(
        'payload too large',
      ),
    );
  });
});
