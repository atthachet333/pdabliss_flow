/**
 * EP03 notification engine scenarios — shared by the MemoryStore suite (tests/) and the real
 * MariaDB suite (tests-db/). Synthetic identities only; the LINE push client is a fake that
 * records calls (automated tests never contact LINE).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeliveryStatus } from '@flow/shared';
import {
  DEFAULT_ENGINE_CONFIG,
  NotificationEngine,
  type EngineConfig,
} from '../../src/notifications/engine.js';
import type { LineMessagingReader } from '../../src/line/messaging.js';
import type { LinePusher, PushOutcome } from '../../src/line/outbound.js';
import { lineSignature } from '../../src/line/webhook.js';
import type { DeliveryRow, Store } from '../../src/store/types.js';
import { BOT_ID, CHANNEL_SECRET } from '../helpers.js';
import {
  appointmentPayload,
  createHarness,
  groupId,
  idem,
  seedGroup,
  seedUser,
  seedWorkspace,
  type Client,
} from './harness.js';

type StoreFactory = () => Promise<Store>;
const MIN = 60_000;

/** Fake push client: scripted outcomes (default accepted), every call recorded. */
export class FakePusher implements LinePusher {
  calls: { to: string; retryKey: string; messages: unknown[] }[] = [];
  script: (PushOutcome | (() => PushOutcome))[] = [];
  onPush: (() => Promise<void>) | null = null;
  async push(req: { to: string; messages: unknown[]; retryKey: string }): Promise<PushOutcome> {
    this.calls.push(req);
    if (this.onPush) await this.onPush();
    const next = this.script.shift();
    if (next) return typeof next === 'function' ? next() : next;
    return { kind: 'accepted', requestId: `req-${this.calls.length}`, duplicate: false };
  }
}

export function fakeReader(state: {
  limit: number;
  used: number;
  group?: number | null;
  fail?: boolean;
}): LineMessagingReader {
  return {
    getBotInfo: async () => ({ userId: BOT_ID, basicId: '@flow', displayName: 'Sally' }),
    getQuota: async () => {
      if (state.fail) throw new Error('down');
      return { type: 'limited', value: state.limit };
    },
    getConsumption: async () => ({ totalUsage: state.used }),
    getGroupMemberCount: async () => {
      if (state.group === null || state.group === undefined) throw new Error('unknown');
      return state.group;
    },
  };
}

async function world(makeStore: StoreFactory) {
  // 2026-11-26 08:00 Bangkok
  const h = await createHarness({
    store: await makeStore(),
    start: Date.UTC(2026, 10, 26, 1, 0, 0),
  });
  const s = h.store;
  const owner = await seedUser(s, 301, { name: 'เจ้าของระบบ', globalRole: 'OWNER' });
  const alice = await seedUser(s, 302, { name: 'อลิซ' });
  const bob = await seedUser(s, 303, { name: 'บ๊อบ' });
  const company = await seedWorkspace(s, 'บริษัททดสอบ EP03', 'COMPANY', [
    { userId: alice.id, role: 'ADMIN' },
    { userId: bob.id, role: 'MEMBER' },
  ]);
  const group = await seedGroup(s, 7, company.id, 'ACTIVE', 4);
  const as = async (u: { token: string }): Promise<Client> => {
    const c = h.client();
    assert.equal((await c.login(u.token)).statusCode, 200);
    return c;
  };
  const a = await as(alice);
  const personal = (await a.get('/api/v1/me'))
    .json()
    .workspaces.find((w: { kind: string }) => w.kind === 'PERSONAL').id as string;
  const mine = (
    (await a.get(`/api/v1/workspaces/${personal}/destinations`)).json().items as {
      id: string;
      mine: boolean;
    }[]
  ).find((d) => d.mine)?.id as string;
  assert.ok(mine, 'alice has a private Sally chat destination');
  const pusher = new FakePusher();
  const quota = { limit: 300, used: 0, group: 4 as number | null, fail: false };
  const reader = fakeReader(quota);
  const engine = (
    mode: EngineConfig['mode'] = 'LIVE_TEST',
    extra: Partial<EngineConfig> = {},
    store: Store = s,
    workerId = 'w1',
  ) =>
    new NotificationEngine(
      {
        store,
        clock: () => new Date(h.clock.t),
        pusher: mode === 'LIVE_TEST' ? pusher : null,
        reader,
        random: () => 0.5,
      },
      {
        ...DEFAULT_ENGINE_CONFIG,
        workerId,
        mode,
        liffId: '1000000001-AbCdEfGh',
        liveTest:
          mode === 'LIVE_TEST'
            ? {
                session: 'ep03-test',
                cap: 5,
                until: new Date(Date.UTC(2026, 11, 31)),
                allowList: new Set([mine, group.id]),
              }
            : null,
        ...extra,
      },
    );
  /** Creates an appointment on 2026-11-27 10:00 Bangkok with given reminders/destinations. */
  const create = async (c: Client, overrides: Record<string, unknown> = {}) => {
    const r = await c.post(
      '/api/v1/appointments',
      appointmentPayload(personal, {
        date: '2026-11-27',
        destinations: [{ destinationId: mine, contentPolicy: 'FULL' }],
        reminders: [
          { kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true },
          { kind: 'CALENDAR', dayOffset: 0, localTime: '06:00', enabled: true },
          { kind: 'RELATIVE', offsetMinutes: 60, enabled: true },
        ],
        ...overrides,
      }),
      idem(),
    );
    assert.equal(r.statusCode, 201, r.body);
    return r.json().appointment as { id: string; version: number };
  };
  const deliveries = async (appointmentId?: string) =>
    s.listDeliveries({ ...(appointmentId ? { appointmentIds: [appointmentId] } : {}), limit: 500 });
  const at = (iso: string) => {
    h.clock.t = Date.parse(iso);
  };
  return {
    h,
    s,
    owner,
    alice,
    bob,
    company,
    group,
    a,
    as,
    personal,
    mine,
    pusher,
    quota,
    engine,
    create,
    deliveries,
    at,
  };
}

const statuses = (rows: DeliveryRow[]) => rows.map((r) => r.status).sort();
const byFire = (rows: DeliveryRow[], iso: string) =>
  rows.find((r) => r.fireAt.toISOString() === iso) as DeliveryRow;

// Reminder instants for 2026-11-27 10:00 Bangkok (03:00Z):
const PREV_DAY = '2026-11-26T11:00:00.000Z'; // 26 Nov 18:00 Bangkok
const MORNING = '2026-11-26T23:00:00.000Z'; // 27 Nov 06:00 Bangkok
const HOUR_BEFORE = '2026-11-27T02:00:00.000Z'; // 27 Nov 09:00 Bangkok

export function defineEp03(
  name: string,
  makeStore: StoreFactory,
  makeSecondStore?: () => Promise<Store>,
) {
  describe(`EP03 notification engine (${name})`, () => {
    it('materializes one delivery per reminder instant × destination, idempotently and independent of rule ids', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const e = w.engine('DISABLED');
      await e.tick();
      await e.tick();
      let rows = await w.deliveries(appt.id);
      assert.equal(rows.length, 3, 'three instants × one destination');
      assert.deepEqual(
        rows.map((r) => r.fireAt.toISOString()).sort(),
        [PREV_DAY, MORNING, HOUR_BEFORE].sort(),
      );
      // An unrelated edit replaces every rule row (EP02) — it must not duplicate deliveries.
      const detail = (await w.a.get(`/api/v1/appointments/${appt.id}`)).json();
      const upd = await w.a.put(`/api/v1/appointments/${appt.id}`, {
        version: detail.version,
        appointment: appointmentPayload(w.personal, {
          title: 'แก้ชื่อแล้ว',
          date: '2026-11-27',
          destinations: [{ destinationId: w.mine, contentPolicy: 'FULL' }],
          reminders: [
            { kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true },
            { kind: 'CALENDAR', dayOffset: 0, localTime: '06:00', enabled: true },
            { kind: 'RELATIVE', offsetMinutes: 60, enabled: true },
          ],
        }),
      });
      assert.equal(upd.statusCode, 200, upd.body);
      await e.tick({ forceReconcile: true });
      rows = await w.deliveries(appt.id);
      assert.equal(rows.length, 3);
      assert.deepEqual(statuses(rows), ['PENDING', 'PENDING', 'PENDING']);
      assert.equal(
        new Set(rows.map((r) => r.retryKey)).size,
        3,
        'one stable retry key per delivery',
      );
    });

    it('DISABLED and DRY_RUN never call LINE; due rows are closed truthfully (no later catch-up)', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      w.at(PREV_DAY);
      await w.engine('DISABLED').tick();
      w.at(MORNING);
      await w.engine('DRY_RUN').tick();
      const rows = await w.deliveries(appt.id);
      assert.equal(byFire(rows, PREV_DAY).reasonCode, 'outbound-disabled');
      assert.equal(byFire(rows, MORNING).reasonCode, 'dry-run');
      assert.equal(byFire(rows, MORNING).templateId, 'morning');
      assert.equal(byFire(rows, PREV_DAY).status, 'SUPPRESSED');
      assert.equal(w.pusher.calls.length, 0);
      // Switching to LIVE_TEST later never replays them.
      await w.engine('LIVE_TEST').tick();
      assert.equal(w.pusher.calls.length, 0);
    });

    it('LIVE_TEST: an allow-listed private delivery is pushed once with its retry key, accepted and charged once', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const e = w.engine('LIVE_TEST');
      w.at(PREV_DAY);
      assert.equal(await e.refreshQuota(), 'ok');
      await e.tick();
      await e.tick();
      assert.equal(w.pusher.calls.length, 1, 'never pushed twice');
      const d = byFire(await w.deliveries(appt.id), PREV_DAY);
      assert.equal(d.status, 'ACCEPTED');
      assert.equal(d.templateId, 'previous-day');
      assert.equal(w.pusher.calls[0]?.retryKey, d.retryKey);
      assert.equal(w.pusher.calls[0]?.to, w.alice.line);
      const msg = JSON.stringify(w.pusher.calls[0]?.messages);
      assert.ok(msg.includes('พรุ่งนี้มีนัดนะคะ'));
      assert.ok(msg.includes(`https://liff.line.me/1000000001-AbCdEfGh/appointments/${appt.id}`));
      assert.ok(!msg.includes('postback'), 'no postback actions');
      const m = await w.s.getQuotaMonth('2026-11');
      assert.deepEqual([m?.reserved, m?.committedSinceRead, m?.committedTotal], [0, 1, 1]);
    });

    it('stale reminders (more than 10 minutes late) expire and are never sent', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const e = w.engine('LIVE_TEST');
      await e.tick();
      h11(w, PREV_DAY);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 0);
      assert.equal(byFire(await w.deliveries(appt.id), PREV_DAY).status, 'EXPIRED');
    });

    it('rescheduling keeps fixed-time reminders, moves the relative one and cancels the superseded instant', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const e = w.engine('DISABLED');
      await e.tick();
      const detail = (await w.a.get(`/api/v1/appointments/${appt.id}`)).json();
      const r = await w.a.put(`/api/v1/appointments/${appt.id}`, {
        version: detail.version,
        appointment: appointmentPayload(w.personal, {
          date: '2026-11-27',
          startTime: '13:00',
          endTime: '14:00',
          destinations: [{ destinationId: w.mine, contentPolicy: 'FULL' }],
          reminders: [
            { kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true },
            { kind: 'CALENDAR', dayOffset: 0, localTime: '06:00', enabled: true },
            { kind: 'RELATIVE', offsetMinutes: 60, enabled: true },
          ],
        }),
      });
      assert.equal(r.statusCode, 200, r.body);
      // The synchronous hook cancelled the old instant inside the update transaction.
      assert.equal(byFire(await w.deliveries(appt.id), HOUR_BEFORE).status, 'CANCELLED');
      assert.equal(byFire(await w.deliveries(appt.id), HOUR_BEFORE).reasonCode, 'superseded');
      w.at('2026-11-26T10:00:00.000Z'); // 12:00 next day is now inside the 26 h lookahead
      await e.tick();
      const rows = await w.deliveries(appt.id);
      assert.equal(byFire(rows, PREV_DAY).status, 'PENDING', 'previous-day 18:00 unchanged');
      assert.equal(byFire(rows, MORNING).status, 'PENDING', 'same-day 06:00 unchanged');
      assert.equal(
        byFire(rows, '2026-11-27T05:00:00.000Z').status,
        'PENDING',
        'one hour before moved to 12:00',
      );
    });

    it('cancellation and paid bills suppress queued deliveries; a payment correction restores future ones', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const e = w.engine('DISABLED');
      await e.tick();
      const v = (await w.a.get(`/api/v1/appointments/${appt.id}`)).json().version;
      assert.equal(
        (await w.a.post(`/api/v1/appointments/${appt.id}/cancel`, { version: v })).statusCode,
        200,
      );
      assert.deepEqual(statuses(await w.deliveries(appt.id)), [
        'CANCELLED',
        'CANCELLED',
        'CANCELLED',
      ]);

      const bill = await w.create(w.a, {
        title: 'ค่าน้ำ',
        kind: 'BILL',
        bill: { amount: '450' },
        allDay: true,
        startTime: null,
        endTime: null,
        reminders: [
          { kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true },
          { kind: 'CALENDAR', dayOffset: 0, localTime: '08:00', enabled: true },
        ],
      });
      await e.tick();
      let bv = (await w.a.get(`/api/v1/appointments/${bill.id}`)).json().version;
      assert.equal(
        (await w.a.post(`/api/v1/appointments/${bill.id}/payment`, { version: bv, status: 'PAID' }))
          .statusCode,
        200,
      );
      let rows = await w.deliveries(bill.id);
      assert.deepEqual(statuses(rows), ['SUPPRESSED', 'SUPPRESSED']);
      assert.ok(rows.every((r) => r.reasonCode === 'bill-paid'));
      bv = (await w.a.get(`/api/v1/appointments/${bill.id}`)).json().version;
      assert.equal(
        (
          await w.a.post(`/api/v1/appointments/${bill.id}/payment`, {
            version: bv,
            status: 'UNPAID',
          })
        ).statusCode,
        200,
      );
      await e.tick();
      rows = await w.deliveries(bill.id);
      assert.deepEqual(
        statuses(rows),
        ['PENDING', 'PENDING'],
        'correction to unpaid restores reminders',
      );
      // Bill template + amount at send time (live).
      const live = w.engine('LIVE_TEST');
      w.at('2026-11-26T11:00:00.000Z');
      await live.refreshQuota();
      await live.tick();
      const sent = JSON.stringify(w.pusher.calls.at(-1)?.messages);
      assert.ok(sent.includes('พรุ่งนี้ครบกำหนดชำระนะคะ') && sent.includes('450.00 บาท'), sent);
    });

    it('suspension and revocation suppress queued private deliveries; reinstatement never replays them', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      await w.engine('DISABLED').tick();
      const o = await w.as(w.owner);
      const r = await o.post(`/api/v1/admin/users/${w.alice.id}/status`, { action: 'suspend' });
      assert.equal(r.statusCode, 200, r.body);
      let rows = await w.deliveries(appt.id);
      assert.ok(
        rows.every((x) => x.status === 'SUPPRESSED' && x.reasonCode === 'recipient-inactive'),
      );
      assert.equal(
        (await o.post(`/api/v1/admin/users/${w.alice.id}/status`, { action: 'reinstate' }))
          .statusCode,
        200,
      );
      await w.engine('DISABLED').tick();
      rows = await w.deliveries(appt.id);
      assert.ok(
        rows.every((x) => x.status === 'SUPPRESSED'),
        'not revived after reinstatement',
      );
    });

    it('send-time eligibility: revoked creator, unlinked group and privacy-safe group content', async () => {
      const w = await world(makeStore);
      const c = await w.as(w.alice);
      const r = await c.post(
        '/api/v1/appointments',
        appointmentPayload(w.company.id, {
          title: 'ประชุมลับเรื่องเงินเดือน',
          location: 'ห้องประชุม 3',
          date: '2026-11-27',
          visibility: 'PRIVATE',
          destinations: [{ destinationId: w.group.id, contentPolicy: 'PRIVACY_SAFE' }],
          reminders: [{ kind: 'RELATIVE', offsetMinutes: 60, enabled: true }],
        }),
        idem(),
      );
      assert.equal(r.statusCode, 201, r.body);
      const id = r.json().appointment.id as string;
      const e = w.engine('LIVE_TEST');
      w.at(HOUR_BEFORE);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 1);
      const body = JSON.stringify(w.pusher.calls[0]?.messages);
      assert.ok(
        !body.includes('เงินเดือน') && !body.includes('ห้องประชุม'),
        'no title / location in a group',
      );
      assert.ok(
        body.includes('/today') && !body.includes(id),
        'group link never names the appointment',
      );
      assert.equal(w.pusher.calls[0]?.to, groupId(7));
      const d = (await w.deliveries(id))[0] as DeliveryRow;
      assert.equal(d.estimatedCost, 4, 'group cost = fresh member count');
      // Unlinking the group suppresses everything queued for it.
      const c2 = await w.as(w.alice);
      const second = await c2.post(
        '/api/v1/appointments',
        appointmentPayload(w.company.id, {
          date: '2026-11-28',
          visibility: 'WORKSPACE',
          destinations: [{ destinationId: w.group.id, contentPolicy: 'FULL' }],
          reminders: [{ kind: 'RELATIVE', offsetMinutes: 60, enabled: true }],
        }),
        idem(),
      );
      assert.equal(second.statusCode, 201, second.body);
      await e.tick();
      const o = await w.as(w.owner);
      assert.equal(
        (await o.post(`/api/v1/admin/destinations/${w.group.id}/unlink`)).statusCode,
        200,
      );
      const rows = await w.deliveries(second.json().appointment.id);
      assert.equal(rows[0]?.status, 'SUPPRESSED');
      assert.equal(rows[0]?.reasonCode, 'destination-not-authorized');
    });

    it('pause blocks claims; emergency stop between reservation and push releases the job without sending', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const o = await w.as(w.owner);
      const e = w.engine('LIVE_TEST');
      await e.tick();
      const pause = await o.post('/api/v1/admin/notifications/control', {
        action: 'pause',
        reason: 'ทดสอบหยุดชั่วคราว',
      });
      assert.equal(pause.statusCode, 200, pause.body);
      w.at(PREV_DAY);
      await e.refreshQuota();
      const t = await e.tick();
      assert.equal(t.control, 'PAUSED');
      assert.equal(t.claimed, 0);
      assert.equal(w.pusher.calls.length, 0);
      // Resume — still on time → sent normally.
      const o2 = await w.as(w.owner);
      assert.equal(
        (
          await o2.post('/api/v1/admin/notifications/control', {
            action: 'resume',
            reason: 'กลับมาส่งต่อ',
          })
        ).statusCode,
        200,
      );
      // Emergency stop lands while the worker is between reservation and the push: the engine
      // reads the control row (1) at tick start, (2) at dispatch start, (3) right before the push.
      const store = w.s;
      const origGet = store.getControl.bind(store);
      let reads = 0;
      store.getControl = async () => {
        reads += 1;
        if (reads === 3) {
          const c = (await origGet())!;
          await store.updateControl(c.version, {
            state: 'EMERGENCY_STOP',
            reason: 'test',
            updatedAt: new Date(w.h.clock.t),
          });
        }
        return origGet();
      };
      try {
        await e.tick();
      } finally {
        store.getControl = origGet;
      }
      assert.ok(reads >= 3);
      assert.equal(w.pusher.calls.length, 0, 'emergency stop wins before transmission');
      const d = byFire(await w.deliveries(appt.id), PREV_DAY);
      assert.equal(d.status, 'PENDING');
      assert.equal((await store.getQuotaMonth('2026-11'))?.reserved, 0, 'reservation released');
      // Resuming from an emergency stop needs an explicit review.
      const bad = await o2.post('/api/v1/admin/notifications/control', {
        action: 'resume',
        reason: 'กลับมา',
      });
      assert.equal(bad.statusCode, 400);
      assert.equal(bad.json().error.code, 'REVIEW_REQUIRED');
      const ok = await o2.post('/api/v1/admin/notifications/control', {
        action: 'resume',
        reason: 'ตรวจแล้ว',
        reviewed: true,
      });
      assert.equal(ok.statusCode, 200, ok.body);
      // Missed while stopped → expires, never flooded later.
      h11(w, PREV_DAY);
      await e.tick();
      assert.equal(byFire(await w.deliveries(appt.id), PREV_DAY).status, 'EXPIRED');
      assert.equal(w.pusher.calls.length, 0);
      const audit = await store.listAudit({ resourceTypes: ['notification_control'], limit: 10 });
      assert.deepEqual(
        audit.map((x) => x.action).sort(),
        ['notifications.paused', 'notifications.resumed', 'notifications.resumed'].sort(),
      );
    });

    it('retries reuse the retry key; 409 means already accepted; timeouts become uncertain when stale', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const e = w.engine('LIVE_TEST');
      w.at(PREV_DAY);
      await e.refreshQuota();
      w.pusher.script.push({
        kind: 'retryable',
        status: 500,
        reason: 'provider-server-error',
        sent: true,
        retryAfterMs: null,
      });
      w.pusher.script.push({ kind: 'accepted', requestId: 'accepted-earlier', duplicate: true });
      await e.tick();
      let d = byFire(await w.deliveries(appt.id), PREV_DAY);
      assert.equal(d.status, 'RETRY_PENDING');
      assert.equal(d.maybeSent, true);
      assert.ok(d.nextAttemptAt.getTime() > w.h.clock.t);
      w.h.clock.t = d.nextAttemptAt.getTime();
      await e.tick();
      d = byFire(await w.deliveries(appt.id), PREV_DAY);
      assert.equal(d.status, 'ACCEPTED');
      assert.equal(d.httpStatus, 409);
      assert.equal(w.pusher.calls[0]?.retryKey, w.pusher.calls[1]?.retryKey, 'same retry key');
      const m = await w.s.getQuotaMonth('2026-11');
      assert.equal(m?.committedTotal, 1, 'charged exactly once');

      // MORNING: timeout, then the reminder goes stale → uncertain, never resent.
      w.at(MORNING);
      w.pusher.script.push({
        kind: 'retryable',
        status: null,
        reason: 'provider-timeout',
        sent: true,
        retryAfterMs: null,
      });
      await e.refreshQuota();
      await e.tick();
      h11(w, MORNING);
      await e.tick();
      d = byFire(await w.deliveries(appt.id), MORNING);
      assert.equal(d.status, 'DELIVERY_UNCERTAIN');
      assert.equal(w.pusher.calls.length, 3);

      // HOUR_BEFORE: 400 → permanent failure, no retry.
      w.at(HOUR_BEFORE);
      w.pusher.script.push({ kind: 'rejected', status: 400, reason: 'provider-rejected' });
      await e.refreshQuota();
      await e.tick();
      w.h.clock.t += 5 * MIN;
      await e.tick();
      d = byFire(await w.deliveries(appt.id), HOUR_BEFORE);
      assert.equal(d.status, 'FAILED');
      assert.equal(w.pusher.calls.length, 4);
    });

    it('lease recovery: a crashed SENDING row is retried with the same key; a crashed claim is re-queued', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const e = w.engine('LIVE_TEST');
      w.at(PREV_DAY);
      await e.refreshQuota();
      await e.tick({});
      // Simulate a worker that died after the request was sent.
      const sent = byFire(await w.deliveries(appt.id), PREV_DAY);
      await w.s.updateDelivery(
        sent.id,
        { statuses: ['ACCEPTED'] },
        {
          status: 'SENDING',
          leaseOwner: 'dead-worker',
          leaseUntil: new Date(w.h.clock.t - 1),
          reservedCost: 1,
          quotaMonth: '2026-11',
        },
      );
      w.pusher.script.push({ kind: 'accepted', requestId: 'dup', duplicate: true });
      w.h.clock.t += MIN;
      await e.tick();
      const again = byFire(await w.deliveries(appt.id), PREV_DAY);
      assert.equal(again.status, 'ACCEPTED');
      assert.equal(w.pusher.calls.at(-1)?.retryKey, sent.retryKey);
      const claimed = byFire(await w.deliveries(appt.id), MORNING);
      await w.s.updateDelivery(
        claimed.id,
        { statuses: ['PENDING'] },
        {
          status: 'CLAIMED',
          leaseOwner: 'dead-worker',
          leaseUntil: new Date(w.h.clock.t - 1),
        },
      );
      assert.equal(await e.recoverLeases(new Date(w.h.clock.t)), 1);
      assert.equal((await w.s.getDelivery(claimed.id))?.status, 'PENDING');
    });

    it('quota: unavailable, stale, exhausted, exact boundary, live-test cap and unknown group cost all fail closed', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      let e = w.engine('LIVE_TEST');
      w.at(PREV_DAY);
      await e.tick(); // never read → unavailable
      assert.equal(byFire(await w.deliveries(appt.id), PREV_DAY).reasonCode, 'quota-unavailable');
      w.at(MORNING);
      w.quota.used = 299; // exactly one message left
      await e.refreshQuota();
      await e.tick();
      assert.equal(
        byFire(await w.deliveries(appt.id), MORNING).status,
        'ACCEPTED',
        'boundary: 1 left, cost 1',
      );
      w.at(HOUR_BEFORE);
      w.quota.fail = true; // the last read is now hours old → stale
      await e.refreshQuota();
      await e.tick();
      assert.equal(byFire(await w.deliveries(appt.id), HOUR_BEFORE).reasonCode, 'quota-stale');

      // Exhausted + cap: a fresh world.
      const v = await world(makeStore);
      const ap = await v.create(v.a);
      e = v.engine('LIVE_TEST', {
        liveTest: {
          session: 'cap-test',
          cap: 1,
          until: new Date(Date.UTC(2026, 11, 31)),
          allowList: new Set([v.mine, v.group.id]),
        },
      });
      v.at(PREV_DAY);
      await e.refreshQuota();
      await e.tick();
      v.at(MORNING);
      await e.refreshQuota();
      await e.tick();
      assert.equal(byFire(await v.deliveries(ap.id), MORNING).reasonCode, 'live-test-cap-reached');
      v.at(HOUR_BEFORE);
      v.quota.used = 300;
      const e2 = v.engine('LIVE_TEST');
      await e2.refreshQuota();
      await e2.tick();
      assert.equal(byFire(await v.deliveries(ap.id), HOUR_BEFORE).status, 'QUOTA_BLOCKED');
      assert.equal(byFire(await v.deliveries(ap.id), HOUR_BEFORE).reasonCode, 'quota-exhausted');
      assert.equal(v.pusher.calls.length, 1, 'only the first one was sent');

      // Unknown group member count → never sent to the group.
      const g = await world(makeStore);
      g.quota.group = null;
      const c = await g.as(g.alice);
      const r = await c.post(
        '/api/v1/appointments',
        appointmentPayload(g.company.id, {
          date: '2026-11-27',
          visibility: 'WORKSPACE',
          destinations: [{ destinationId: g.group.id, contentPolicy: 'FULL' }],
          reminders: [{ kind: 'RELATIVE', offsetMinutes: 60, enabled: true }],
        }),
        idem(),
      );
      assert.equal(r.statusCode, 201, r.body);
      const ge = g.engine('LIVE_TEST');
      g.at(HOUR_BEFORE);
      await ge.refreshQuota();
      await ge.tick();
      const gd = (await g.deliveries(r.json().appointment.id))[0];
      assert.equal(gd?.reasonCode, 'group-cost-unknown');
      assert.equal(g.pusher.calls.length, 0);
    });

    it('EP02-era records are quarantined; unfollowed recipients are suppressed', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a);
      const c = await w.s.ensureControl({
        id: 'global',
        state: 'RUNNING',
        reason: null,
        changedByUserId: null,
        changedAt: null,
        quarantineBefore: null,
        version: 1,
        updatedAt: new Date(w.h.clock.t),
      });
      await w.s.updateControl(c.version, { quarantineBefore: new Date(w.h.clock.t + MIN) });
      const e = w.engine('LIVE_TEST');
      w.at(PREV_DAY);
      await e.refreshQuota();
      await e.tick();
      assert.equal(
        byFire(await w.deliveries(appt.id), PREV_DAY).reasonCode,
        'synthetic-quarantine',
      );
      const c2 = (await w.s.getControl())!;
      await w.s.updateControl(c2.version, { quarantineBefore: null });
      // A new appointment after the quarantine was lifted (the first one stays suppressed).
      const appt2 = await w.create(await w.as(w.alice), {
        title: 'นัดหลังปลดกัก',
        startTime: '10:30',
        endTime: '11:00',
      });
      assert.equal(byFire(await w.deliveries(appt.id), MORNING).reasonCode, 'synthetic-quarantine');
      // A signed unfollow (block) event for Alice.
      const body = JSON.stringify({
        destination: BOT_ID,
        events: [
          {
            type: 'unfollow',
            webhookEventId: '01JEP03UNFOLLOW0000000001',
            timestamp: w.h.clock.t,
            mode: 'active',
            source: { type: 'user', userId: w.alice.line },
            deliveryContext: { isRedelivery: false },
          },
        ],
      });
      const res = await w.h.app.inject({
        method: 'POST',
        url: '/api/line/webhook',
        headers: {
          'content-type': 'application/json',
          'x-line-signature': lineSignature(CHANNEL_SECRET, body),
        },
        payload: body,
      });
      assert.equal(res.statusCode, 200, res.body);
      w.at(MORNING);
      await e.refreshQuota();
      await e.tick();
      assert.equal(
        byFire(await w.deliveries(appt2.id), MORNING).reasonCode,
        'recipient-unfollowed',
      );
      assert.equal(w.pusher.calls.length, 0);
    });

    it('webhook: follow/unfollow registry, duplicates, out-of-order events and group join stay pending', async () => {
      const w = await world(makeStore);
      const send = (events: unknown[]) => {
        const body = JSON.stringify({ destination: BOT_ID, events });
        return w.h.app.inject({
          method: 'POST',
          url: '/api/line/webhook',
          headers: {
            'content-type': 'application/json',
            'x-line-signature': lineSignature(CHANNEL_SECRET, body),
          },
          payload: body,
        });
      };
      const user = `U${'e'.repeat(32)}`;
      const t0 = w.h.clock.t;
      const follow = {
        type: 'follow',
        webhookEventId: '01JEP03FOLLOW000000000001',
        timestamp: t0,
        source: { type: 'user', userId: user },
      };
      const older = {
        type: 'unfollow',
        webhookEventId: '01JEP03UNF0000000000000002',
        timestamp: t0 - 60_000,
        source: { type: 'user', userId: user },
      };
      let r = await send([follow, follow, older]);
      assert.equal(r.statusCode, 200);
      assert.deepEqual([r.json().received, r.json().duplicates], [2, 1]);
      let f = await w.s.getLineFriend(user);
      assert.equal(f?.status, 'FOLLOWING', 'an older unfollow never overrides a newer follow');
      r = await send([{ ...follow, webhookEventId: '01JEP03FOLLOW000000000001' }]);
      assert.equal(r.json().duplicates, 1, 'redelivery deduplicated');
      r = await send([
        {
          type: 'unfollow',
          webhookEventId: '01JEP03UNF0000000000000003',
          timestamp: t0 + 1000,
          source: { type: 'user', userId: user },
        },
      ]);
      f = await w.s.getLineFriend(user);
      assert.equal(f?.status, 'BLOCKED');
      r = await send([
        {
          type: 'join',
          webhookEventId: '01JEP03JOIN00000000000004',
          timestamp: t0,
          source: { type: 'group', groupId: groupId(99) },
        },
      ]);
      const g = await w.s.getDestinationByTarget(groupId(99));
      assert.equal(g?.status, 'PENDING', 'joined groups are never auto-approved');
      assert.equal(g?.workspaceId, null);
      // Admin friends view: masked ids only, registry counts measured.
      const o = await w.as(w.owner);
      const fr = (await o.get('/api/v1/admin/friends')).json();
      assert.equal(fr.registry.blocked, 1);
      assert.equal(fr.unlinkedCount, 1);
      assert.ok(!JSON.stringify(fr).includes(user), 'raw LINE id never returned');
    });

    it('admin: controls need OWNER and a recent LINE login; delivery history redacts private content', async () => {
      const w = await world(makeStore);
      const appt = await w.create(w.a, { title: 'นัดส่วนตัวมาก', location: 'บ้าน' });
      await w.engine('DISABLED').tick();
      const b = await w.as(w.bob);
      assert.equal(
        (await b.post('/api/v1/admin/notifications/control', { action: 'pause', reason: 'ลองดู' }))
          .statusCode,
        404,
      );
      const o = await w.as(w.owner);
      const list = (await o.get('/api/v1/admin/notifications/deliveries')).json();
      assert.equal(list.items.length, 3);
      const text = JSON.stringify(list);
      assert.ok(
        !text.includes('นัดส่วนตัวมาก') && !text.includes('บ้าน') && !text.includes(appt.id),
        text.slice(0, 300),
      );
      assert.ok(
        list.items.every(
          (i: { redacted: boolean; precision: string }) => i.redacted && i.precision === 'hour',
        ),
      );
      const plan = (await o.get('/api/v1/admin/notifications/plan?hours=48')).json();
      assert.equal(plan.eligible, 3);
      assert.ok(!JSON.stringify(plan).includes('นัดส่วนตัวมาก'));
      const ov = (await o.get('/api/v1/admin/notifications')).json();
      assert.equal(ov.engine, 'not-running', 'no heartbeat → not running, never "healthy"');
      assert.deepEqual(ov.controls, { pause: true, resume: true, emergencyStop: true });
      // Recent-auth window (15 min).
      w.h.clock.t += 16 * MIN;
      const late = await o.post('/api/v1/admin/notifications/control', {
        action: 'pause',
        reason: 'ช้าไป',
      });
      assert.equal(late.statusCode, 403);
      assert.equal(late.json().error.code, 'REAUTH_REQUIRED');
      // The creator sees delivery state on her own appointment.
      const mine = (await w.a.get(`/api/v1/appointments/${appt.id}`)).json();
      assert.ok(mine.reminders.every((r: { deliveries: unknown[] }) => r.deliveries.length === 1));
    });

    it('redacted delivery, plan and activity rows never reveal that a private item is a bill', async () => {
      const w = await world(makeStore);
      const bill = await w.create(w.a, {
        title: 'ค่ารักษาพยาบาลลับ',
        kind: 'BILL',
        bill: { amount: '8800' },
        allDay: true,
        startTime: null,
        endTime: null,
        reminders: [{ kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true }],
      });
      const e = w.engine('DRY_RUN');
      w.at(PREV_DAY);
      await e.tick();
      const o = await w.as(w.owner);
      const plan = JSON.stringify(
        (await o.get('/api/v1/admin/notifications/plan?hours=48')).json(),
      );
      const list = JSON.stringify((await o.get('/api/v1/admin/notifications/deliveries')).json());
      const v = (await (await w.as(w.alice)).get(`/api/v1/appointments/${bill.id}`)).json().version;
      assert.equal(
        (
          await (
            await w.as(w.alice)
          ).post(`/api/v1/appointments/${bill.id}/payment`, { version: v, status: 'PAID' })
        ).statusCode,
        200,
      );
      const act = JSON.stringify(
        (await o.get('/api/v1/admin/activity?from=2026-11-26&to=2026-11-30')).json(),
      );
      for (const text of [plan, list, act])
        for (const leak of ['bill-due', 'bill-paid', 'ค่ารักษาพยาบาลลับ', '8800', 'BILL'])
          assert.ok(!text.includes(leak), `leaked ${leak}`);
    });

    if (makeSecondStore)
      it('two workers on independent connections never dispatch the same delivery', async () => {
        const w = await world(makeStore);
        for (let i = 0; i < 4; i++)
          await w.create(w.a, {
            date: '2026-11-27',
            startTime: `1${i}:00`,
            endTime: `1${i}:30`,
            reminders: [{ kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true }],
          });
        const other = await makeSecondStore();
        try {
          const e1 = w.engine('LIVE_TEST', { batchSize: 2 }, w.s, 'worker-a');
          const e2 = w.engine('LIVE_TEST', { batchSize: 2 }, other, 'worker-b');
          w.quota.used = 0;
          await e1.tick();
          w.at(PREV_DAY);
          await e1.refreshQuota();
          await Promise.all([e1.tick(), e2.tick(), e1.tick(), e2.tick()]);
          // Whatever a round left (timing-dependent), later rounds finish; safety is the point.
          for (let i = 0; i < 4; i++) await Promise.all([e1.tick(), e2.tick()]);
          const rows = (await w.deliveries()).filter((r) => r.fireAt.toISOString() === PREV_DAY);
          assert.equal(rows.length, 4);
          assert.deepEqual(statuses(rows), ['ACCEPTED', 'ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
          assert.equal(w.pusher.calls.length, 4, 'exactly one push per delivery');
          assert.equal(new Set(w.pusher.calls.map((c) => c.retryKey)).size, 4);
          const m = await w.s.getQuotaMonth('2026-11');
          assert.deepEqual([m?.reserved, m?.committedTotal], [0, 4]);
        } finally {
          await other.close();
        }
      });
  });
}

/** Sets the clock 11 minutes after an instant (beyond the 10-minute stale window). */
function h11(w: { h: { clock: { t: number } } }, iso: string) {
  w.h.clock.t = Date.parse(iso) + 11 * MIN;
}

export type { DeliveryStatus };
