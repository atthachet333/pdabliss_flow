/**
 * EP05 independent audit remediation — regressions for AUD-001 (label-independent monthly
 * budget), AUD-002 (immediate containment + durable failure accounting) and AUD-003 (durable
 * beta cohort). Shared by the MemoryStore suite (tests/) and the real MariaDB suite (tests-db/);
 * the MariaDB run adds a second independent connection pool for the concurrency cases.
 * The original Codex reproductions (docs/evidence/ep05-codex-audit/) asserted the unsafe
 * behaviour; the first test of each group below is the same scenario asserting the safe one.
 * Synthetic identities only; LINE is a fake push client (no real message is ever sent).
 */
import assert from 'node:assert/strict';

import { after, describe, it } from 'node:test';
import type { PushOutcome } from '../../src/line/outbound.js';
import type { ProductionConfig } from '../../src/notifications/engine.js';
import type { Store } from '../../src/store/types.js';
import { seedUser } from './harness.js';
import { world } from './ep03.js';

type StoreFactory = () => Promise<Store>;
type W = Awaited<ReturnType<typeof world>>;

const MIN = 60_000;
const HOUR_BEFORE = '2026-11-27T02:00:00.000Z'; // 27 Nov 09:00 Bangkok
const ONE_REMINDER = [{ kind: 'RELATIVE', offsetMinutes: 60, enabled: true }];
const UNCERTAIN: Extract<PushOutcome, { kind: 'retryable' }> = {
  kind: 'retryable',
  status: null,
  reason: 'provider-network',
  sent: true,
  retryAfterMs: null,
};
const REJECTED: PushOutcome = { kind: 'rejected', status: 400, reason: 'provider-rejected' };
const NO_RETRY = { baseMs: 15_000, maxMs: 120_000, maxAttempts: 1, jitter: 0 };

const policy = (p: Partial<ProductionConfig> = {}): ProductionConfig => ({
  label: 'internal-beta',
  until: new Date(Date.UTC(2026, 11, 31)),
  monthlyBudget: 150,
  safetyReserve: 30,
  hourlyLimit: 20,
  dailyLimit: 60,
  ...p,
});

function prod(
  w: W,
  p: Partial<ProductionConfig> = {},
  extra: Record<string, unknown> = {},
  store: Store = w.s,
  workerId = 'prod-1',
) {
  return w.engine('PRODUCTION', { production: policy(p), ...extra }, store, workerId);
}

/** N appointments with one reminder each, all due at HOUR_BEFORE. */
async function due(w: W, n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++)
    ids.push((await w.create(w.a, { title: `synthetic-${i + 1}`, reminders: ONE_REMINDER })).id);
  return ids;
}

const control = async (w: W) => (await w.s.getControl())?.state ?? 'RUNNING';
const breakerAudits = async (w: W, kind = 'circuit-breaker') =>
  (await w.s.listAudit({ resourceTypes: ['notification_control'], limit: 100 })).filter(
    (a) => (a.metadata as { kind?: string } | null)?.kind === kind,
  ).length;
const statusesOf = async (w: W) => (await w.deliveries()).map((d) => d.status).sort() as string[];

async function resume(w: W, reviewed = true) {
  const o = await w.as(w.owner);
  return o.post('/api/v1/admin/notifications/control', {
    action: 'resume',
    reason: 'ตรวจสอบสาเหตุแล้ว',
    reviewed,
  });
}

export function defineEp05Remediation(
  name: string,
  makeStore: StoreFactory,
  makeSecondStore?: () => Promise<Store>,
) {
  // Second connection pools are closed even when a test fails (an open pool keeps the process alive).
  const opened: Store[] = [];
  const second = async (w: W): Promise<Store> => {
    if (!makeSecondStore) return w.s;
    const s = await makeSecondStore();
    opened.push(s);
    return s;
  };
  after(async () => {
    for (const s of opened) await s.close().catch(() => undefined);
  });
  // ───────────────────────────────────────────── AUD-001
  describe(`AUD-001 label-independent monthly FLOW budget (${name})`, () => {
    it('Codex reproduction: a new approval label in the same month does NOT reset the budget', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice, 'beta-a');
      await w.enrol(w.alice, 'beta-b');
      await due(w, 2);
      w.at(HOUR_BEFORE);
      const first = prod(w, { label: 'beta-a', monthlyBudget: 1 }, { batchSize: 1 });
      assert.equal(await first.refreshQuota(), 'ok');
      await first.tick({ forceReconcile: true });
      assert.equal(w.pusher.calls.length, 1);
      const second = prod(w, { label: 'beta-b', monthlyBudget: 1 }, { batchSize: 1 });
      assert.equal(await second.refreshQuota(), 'ok');
      await second.tick({ forceReconcile: true });
      assert.equal(w.pusher.calls.length, 1, 'budget 1 is spent once per quota month');
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 1);
      const blocked = (await w.deliveries()).find((d) => d.status === 'QUOTA_BLOCKED');
      assert.equal(blocked?.reasonCode, 'production-budget-reached');
      await w.h.close();
    });

    it('a renewed approval (same label, later expiry) and a restarted worker share the count', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 3);
      w.at(HOUR_BEFORE);
      const a = prod(w, { monthlyBudget: 2 }, { batchSize: 1 });
      await a.refreshQuota();
      await a.tick();
      const renewed = prod(
        w,
        { monthlyBudget: 2, until: new Date(Date.UTC(2027, 0, 31)) },
        { batchSize: 1 },
      );
      await renewed.refreshQuota();
      await renewed.tick();
      const restarted = prod(w, { monthlyBudget: 2 }, { batchSize: 1 }, w.s, 'prod-restarted');
      await restarted.refreshQuota();
      await restarted.tick();
      assert.equal(w.pusher.calls.length, 2);
      assert.deepEqual(await statusesOf(w), ['ACCEPTED', 'ACCEPTED', 'QUOTA_BLOCKED']);
      await w.h.close();
    });

    it('a lower replacement budget never adds capacity; an approved increase does', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 3);
      w.at(HOUR_BEFORE);
      const two = prod(w, { monthlyBudget: 2 }, { batchSize: 1 });
      await two.refreshQuota();
      await two.tick();
      assert.equal(w.pusher.calls.length, 1);
      const lower = prod(w, { label: 'beta-low', monthlyBudget: 1 }, { batchSize: 1 });
      await w.enrol(w.alice, 'beta-low');
      await lower.refreshQuota();
      await lower.tick();
      assert.equal(w.pusher.calls.length, 1, 'budget 1 < 1 already used: nothing more');
      const raised = prod(w, { monthlyBudget: 3 }, { batchSize: 5 });
      await raised.refreshQuota();
      w.at(new Date(Date.parse(HOUR_BEFORE) + MIN).toISOString());
      await raised.tick({ forceReconcile: true });
      // The blocked one is terminal (QUOTA_BLOCKED, never re-sent); the third fits the raise.
      assert.equal(w.pusher.calls.length, 2);
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 2);
      await w.h.close();
    });

    it('canary (LIVE_TEST) consumption in the same month counts against the PRODUCTION budget', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 2);
      w.at(HOUR_BEFORE);
      const canary = w.engine('LIVE_TEST', { batchSize: 1 });
      await canary.refreshQuota();
      await canary.tick();
      assert.equal(w.pusher.calls.length, 1, 'historical canary message');
      const p = prod(w, { monthlyBudget: 1 });
      await p.refreshQuota();
      await p.tick();
      assert.equal(w.pusher.calls.length, 1);
      assert.ok((await w.deliveries()).some((d) => d.reasonCode === 'production-budget-reached'));
      await w.h.close();
    });

    it('PRODUCTION consumption stays in the ledger when the mode changes back to a canary', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 2);
      w.at(HOUR_BEFORE);
      const p = prod(w, {}, { batchSize: 1 });
      await p.refreshQuota();
      await p.tick();
      const canary = w.engine('LIVE_TEST');
      await canary.refreshQuota();
      await canary.tick();
      assert.equal(w.pusher.calls.length, 2);
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 2);
      await w.h.close();
    });

    it('a rejected push is not billed; an uncertain one is charged conservatively', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 3);
      w.pusher.script.push(REJECTED, UNCERTAIN);
      w.at(HOUR_BEFORE);
      const p = prod(w, { monthlyBudget: 1 }, { batchSize: 1, retry: NO_RETRY });
      await p.refreshQuota();
      await p.tick(); // FAILED — not billed
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 0);
      await p.tick(); // DELIVERY_UNCERTAIN — charged, breaker trips
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 1);
      assert.equal(await control(w), 'EMERGENCY_STOP');
      w.at(new Date(Date.parse(HOUR_BEFORE) + MIN).toISOString());
      assert.equal((await resume(w)).statusCode, 200);
      await p.refreshQuota();
      await p.tick();
      assert.equal(w.pusher.calls.length, 2, 'the budget is already used by the uncertain one');
      assert.ok((await w.deliveries()).some((d) => d.reasonCode === 'production-budget-reached'));
      await w.h.close();
    });

    it('a new Bangkok quota month starts a fresh budget without carrying reservations', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 1);
      await w.create(w.a, { date: '2026-12-02', reminders: ONE_REMINDER, title: 'synthetic-dec' });
      w.at(HOUR_BEFORE);
      const p = prod(w, { monthlyBudget: 1 });
      await p.refreshQuota();
      await p.tick();
      assert.equal(w.pusher.calls.length, 1);
      w.at('2026-12-02T02:00:00.000Z');
      const dec = prod(w, { monthlyBudget: 1 });
      assert.equal(await dec.refreshQuota(), 'ok');
      await dec.tick();
      assert.equal(w.pusher.calls.length, 2);
      const nov = await w.s.getQuotaMonth('2026-11');
      const decLedger = await w.s.getQuotaMonth('2026-12');
      assert.deepEqual([nov?.committedTotal, nov?.reserved], [1, 0]);
      assert.deepEqual([decLedger?.committedTotal, decLedger?.reserved], [1, 0]);
      await w.h.close();
    });

    it('two workers on separate connections claiming at once share one budget', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 4);
      w.at(HOUR_BEFORE);
      const other = await second(w);
      const a = prod(w, { monthlyBudget: 2 }, { batchSize: 2 }, w.s, 'prod-a');
      const b = prod(
        w,
        { label: 'beta-other', monthlyBudget: 2 },
        { batchSize: 2 },
        other,
        'prod-b',
      );
      await w.enrol(w.alice, 'beta-other');
      await a.refreshQuota();
      await Promise.all([a.tick(), b.tick()]);
      assert.equal(
        w.pusher.calls.length,
        2,
        'never more than the budget across workers and labels',
      );
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 2);
      await w.h.close();
    });
  });

  // ───────────────────────────────────────────── AUD-002
  describe(`AUD-002 immediate containment and durable failure accounting (${name})`, () => {
    it('Codex reproduction: the first DELIVERY_UNCERTAIN stops the claimed batch before another push', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 3);
      w.at(HOUR_BEFORE);
      w.pusher.script.push(
        UNCERTAIN,
        { kind: 'accepted', requestId: 'accepted-2', duplicate: false },
        { kind: 'accepted', requestId: 'accepted-3', duplicate: false },
      );
      const engine = prod(w, {}, { retry: NO_RETRY });
      assert.equal(await engine.refreshQuota(), 'ok');
      const result = await engine.tick({ forceReconcile: true });
      assert.equal(result.outcomes.DELIVERY_UNCERTAIN, 1);
      assert.equal(result.outcomes.ACCEPTED, undefined);
      assert.equal(result.outcomes.released, 2);
      assert.equal(w.pusher.calls.length, 1, 'provider call count stays one');
      assert.equal(await control(w), 'EMERGENCY_STOP');
      assert.equal(result.control, 'EMERGENCY_STOP');
      assert.equal(await breakerAudits(w), 1, 'one audited trip');
      // Unstarted claims are back in the queue with their original retry keys.
      const rows = await w.deliveries();
      assert.deepEqual(rows.map((d) => d.status).sort(), [
        'DELIVERY_UNCERTAIN',
        'PENDING',
        'PENDING',
      ]);
      assert.ok(rows.every((d) => d.leaseOwner === null));
      await w.h.close();
    });

    it('with many claimed messages only the first reaches the provider', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 6);
      w.at(HOUR_BEFORE);
      w.pusher.script.push(UNCERTAIN);
      const engine = prod(w, {}, { retry: NO_RETRY });
      await engine.refreshQuota();
      const r = await engine.tick();
      assert.equal(r.claimed, 6);
      assert.equal(r.outcomes.released, 5);
      assert.equal(w.pusher.calls.length, 1);
      await w.h.close();
    });

    it('Codex reproduction: failures split across ticks trip at the threshold before a fourth call', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 4);
      w.at(HOUR_BEFORE);
      for (let i = 0; i < 4; i += 1) w.pusher.script.push(REJECTED);
      const engine = prod(w, {}, { batchSize: 2 });
      assert.equal(await engine.refreshQuota(), 'ok');
      const first = await engine.tick({ forceReconcile: true });
      assert.equal(first.outcomes.FAILED, 2);
      assert.equal(await control(w), 'RUNNING');
      const second = await engine.tick({ forceReconcile: true });
      assert.equal(second.outcomes.FAILED, 1);
      assert.equal(second.outcomes.released, 1);
      assert.equal(w.pusher.calls.length, 3, 'no fourth provider call');
      assert.equal(await control(w), 'EMERGENCY_STOP');
      assert.equal(await breakerAudits(w), 1);
      await w.h.close();
    });

    it('the failure count survives a worker restart and an approval label change', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await w.enrol(w.alice, 'beta-renamed');
      await due(w, 4);
      w.at(HOUR_BEFORE);
      for (let i = 0; i < 4; i += 1) w.pusher.script.push(REJECTED);
      const before = prod(w, {}, { batchSize: 2 }, w.s, 'prod-before-crash');
      await before.refreshQuota();
      await before.tick();
      assert.equal(await control(w), 'RUNNING');
      // A new process (new engine, new worker id) with a different approval label.
      const after = prod(w, { label: 'beta-renamed' }, { batchSize: 2 }, w.s, 'prod-after-restart');
      await after.refreshQuota();
      await after.tick();
      assert.equal(w.pusher.calls.length, 3);
      assert.equal(await control(w), 'EMERGENCY_STOP');
      await w.h.close();
    });

    it('a stop tripped by one worker stops the claims another worker already holds', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 3);
      w.at(HOUR_BEFORE);
      const other = await second(w);
      const a = prod(w, {}, { batchSize: 1, retry: NO_RETRY }, w.s, 'prod-a');
      const b = prod(w, {}, { batchSize: 2 }, other, 'prod-b');
      await a.refreshQuota();
      await a.materialize(new Date(HOUR_BEFORE));
      // Worker B claims two rows first, then worker A trips the breaker.
      const claimed = await other.claimDeliveries({
        now: new Date(HOUR_BEFORE),
        limit: 2,
        workerId: 'prod-b',
        leaseUntil: new Date(Date.parse(HOUR_BEFORE) + MIN),
      });
      assert.equal(claimed.length, 2);
      w.pusher.script.push(UNCERTAIN);
      await a.tick();
      assert.equal(await control(w), 'EMERGENCY_STOP');
      for (const d of claimed) assert.equal(await b.dispatch(d), 'released');
      assert.equal(w.pusher.calls.length, 1);
      await w.h.close();
    });

    it('an emergency stop during an in-flight push: that push is recorded honestly, nothing else is sent', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 3);
      w.at(HOUR_BEFORE);
      const o = await w.as(w.owner);
      w.pusher.onPush = async () => {
        w.pusher.onPush = null;
        const r = await o.post('/api/v1/admin/notifications/control', {
          action: 'emergency-stop',
          reason: 'หยุดระหว่างส่ง',
        });
        assert.equal(r.statusCode, 200);
      };
      const e = prod(w);
      await e.refreshQuota();
      const r = await e.tick();
      assert.equal(w.pusher.calls.length, 1);
      assert.equal(r.outcomes.ACCEPTED, 1, 'LINE accepted it: recorded, never "recalled"');
      assert.equal(r.outcomes.released, 2);
      assert.deepEqual(await statusesOf(w), ['ACCEPTED', 'PENDING', 'PENDING']);
      await w.h.close();
    });

    it('approval expiry during an in-flight push: the push is recorded, the rest is not sent', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 2);
      w.at(HOUR_BEFORE);
      const until = new Date(Date.parse(HOUR_BEFORE) + 30_000);
      w.pusher.onPush = async () => {
        w.pusher.onPush = null;
        w.h.clock.t = until.getTime() + 1000;
      };
      const e = prod(w, { until }, { batchSize: 2 });
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 1);
      const rows = await w.deliveries();
      assert.deepEqual(rows.map((d) => d.status).sort(), ['ACCEPTED', 'SUPPRESSED']);
      assert.ok(rows.some((d) => d.reasonCode === 'production-window-closed'));
      await w.h.close();
    });

    it('claims left by a crashed worker are recovered and, while stopped, expire with an auditable reason', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 2);
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.materialize(new Date(HOUR_BEFORE));
      await w.s.claimDeliveries({
        now: new Date(HOUR_BEFORE),
        limit: 5,
        workerId: 'crashed',
        leaseUntil: new Date(Date.parse(HOUR_BEFORE) + 10_000),
      });
      assert.equal(await e.tripEmergencyStop('test containment'), true);
      w.h.clock.t = Date.parse(HOUR_BEFORE) + 20_000;
      const r = await e.tick();
      assert.equal(r.recovered, 2);
      assert.deepEqual(await statusesOf(w), ['PENDING', 'PENDING']);
      w.h.clock.t = Date.parse(HOUR_BEFORE) + 11 * MIN;
      await e.tick();
      const rows = await w.deliveries();
      assert.ok(rows.every((d) => d.status === 'EXPIRED' && d.reasonCode === 'emergency-stop'));
      assert.equal(w.pusher.calls.length, 0);
      await w.h.close();
    });

    it('a provider timeout keeps the retry key, backs off the batch and does not trip; LINE dedupes the retry', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 2);
      w.at(HOUR_BEFORE);
      w.pusher.script.push({ ...UNCERTAIN, reason: 'provider-timeout' });
      const e = prod(w);
      await e.refreshQuota();
      const r = await e.tick();
      assert.equal(w.pusher.calls.length, 1);
      assert.equal(r.outcomes.RETRY_PENDING, 1);
      assert.equal(r.outcomes.released, 1, 'the rest of the batch waits');
      assert.equal(await control(w), 'RUNNING');
      const pending = (await w.deliveries()).find((d) => d.status === 'RETRY_PENDING');
      assert.ok(pending?.maybeSent);
      w.pusher.script.push(
        { kind: 'accepted', requestId: 'dup', duplicate: true },
        { kind: 'accepted', requestId: 'two', duplicate: false },
      );
      w.h.clock.t = (pending?.nextAttemptAt.getTime() ?? 0) + 1000;
      await e.refreshQuota();
      await e.tick();
      await e.tick();
      assert.deepEqual(await statusesOf(w), ['ACCEPTED', 'ACCEPTED']);
      const keys = w.pusher.calls.map((c) => c.retryKey);
      assert.equal(
        keys[0],
        keys.find((k, i) => i > 0 && k === keys[0]),
        'retry reused the key',
      );
      assert.equal(new Set(keys).size, 2, 'two deliveries, two retry keys');
      await w.h.close();
    });

    it('an unknown provider response with no retry left trips the breaker', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 2);
      w.at(HOUR_BEFORE);
      w.pusher.script.push({ ...UNCERTAIN, reason: 'provider-invalid-response', status: 200 });
      const e = prod(w, {}, { retry: NO_RETRY });
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 1);
      assert.equal(await control(w), 'EMERGENCY_STOP');
      await w.h.close();
    });

    it('an uncertain row recorded outside dispatch (crash recovery) trips the breaker at the next tick', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      const [id] = await due(w, 1);
      w.at(HOUR_BEFORE);
      await prod(w).materialize(new Date(HOUR_BEFORE));
      const [d] = await w.deliveries(id);
      assert.ok(d);
      // A delivery that became DELIVERY_UNCERTAIN in a previous process.
      await w.s.updateDelivery(
        d.id,
        { statuses: ['PENDING'] },
        {
          status: 'DELIVERY_UNCERTAIN',
          attempts: 1,
          maybeSent: true,
          mode: 'PRODUCTION',
          firstAttemptAt: new Date(HOUR_BEFORE),
          updatedAt: new Date(HOUR_BEFORE),
          completedAt: new Date(HOUR_BEFORE),
        },
      );
      const e = prod(w);
      await e.refreshQuota();
      const r = await e.tick();
      assert.equal(r.claimed, 0);
      assert.equal(await control(w), 'EMERGENCY_STOP');
      await w.h.close();
    });

    it('owner review is required to resume; after resume the uncertain row is never re-sent', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 3);
      w.at(HOUR_BEFORE);
      w.pusher.script.push(UNCERTAIN);
      const e = prod(w, {}, { retry: NO_RETRY });
      await e.refreshQuota();
      await e.tick();
      assert.equal(await control(w), 'EMERGENCY_STOP');
      assert.equal((await resume(w, false)).statusCode, 400, 'REVIEW_REQUIRED');
      w.h.clock.t = Date.parse(HOUR_BEFORE) + 30_000;
      assert.equal((await resume(w, true)).statusCode, 200);
      await e.refreshQuota();
      await e.tick();
      await e.tick();
      assert.equal(await control(w), 'RUNNING', 'the reviewed uncertainty does not re-trip');
      assert.equal(
        w.pusher.calls.length,
        3,
        'two remaining sent once each; the uncertain one never again',
      );
      assert.deepEqual(await statusesOf(w), ['ACCEPTED', 'ACCEPTED', 'DELIVERY_UNCERTAIN']);
      assert.equal(new Set(w.pusher.calls.map((c) => c.retryKey)).size, 3);
      await w.h.close();
    });

    it('a push whose outcome was lost is retried by a new process with the same retry key: no duplicate', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      const [id] = await due(w, 1);
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.refreshQuota();
      // The transport fails after LINE may have received the push (outcome unknown).
      w.pusher.onPush = async () => {
        w.pusher.onPush = null;
        throw new Error('connection reset after the request was written');
      };
      await e.tick();
      const [d] = await w.deliveries(id);
      assert.equal(d?.status, 'RETRY_PENDING');
      assert.equal(d?.maybeSent, true);
      assert.equal(await control(w), 'RUNNING', 'a retryable unknown outcome is not yet uncertain');
      w.h.clock.t = Date.parse(HOUR_BEFORE) + 2 * MIN;
      const restarted = prod(w, {}, {}, w.s, 'prod-restarted');
      await restarted.refreshQuota();
      w.pusher.script.push({ kind: 'accepted', requestId: 'dup', duplicate: true });
      await restarted.tick();
      await restarted.tick();
      const [after] = await w.deliveries(id);
      assert.equal(after?.status, 'ACCEPTED');
      assert.equal(w.pusher.calls.length, 2);
      assert.equal(w.pusher.calls[0]?.retryKey, w.pusher.calls[1]?.retryKey);
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 1, 'charged once');
      await w.h.close();
    });
  });

  // ───────────────────────────────────────────── AUD-003
  describe(`AUD-003 durable internal beta cohort (${name})`, () => {
    it('Codex reproduction: an ACTIVE user outside the cohort receives nothing (default deny)', async () => {
      const w = await world(makeStore);
      await due(w, 1);
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 0);
      const [d] = await w.deliveries();
      assert.equal(d?.status, 'SUPPRESSED');
      assert.equal(d?.reasonCode, 'not-in-beta-cohort');
      await w.h.close();
    });

    it('a cohort member receives the reminder once', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 1);
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 1);
      assert.equal(w.pusher.calls[0]?.to, w.alice.line);
      await w.h.close();
    });

    it('approving a new account for FLOW never adds it to the cohort', async () => {
      const w = await world(makeStore);
      const newcomer = await seedUser(w.s, 390, { name: 'ผู้ใช้ใหม่' });
      const o = await w.as(w.owner);
      const view = (await o.get('/api/v1/admin/notifications/cohort?label=internal-beta')).json();
      assert.deepEqual(view.members, []);
      assert.ok(view.candidates.some((c: { userId: string }) => c.userId === newcomer.id));
      assert.equal(await w.s.countActiveCohortMembers('internal-beta'), 0);
      await w.h.close();
    });

    it('owner-only, audited cohort changes; non-owners cannot read or change it', async () => {
      const w = await world(makeStore);
      const alice = w.a;
      const denied = await alice.post('/api/v1/admin/notifications/cohort', {
        action: 'add',
        label: 'internal-beta',
        userId: w.alice.id,
      });
      assert.equal(denied.statusCode, 404);
      assert.equal(
        (await alice.get('/api/v1/admin/notifications/cohort?label=internal-beta')).statusCode,
        404,
      );
      const o = await w.as(w.owner);
      const add = await o.post('/api/v1/admin/notifications/cohort', {
        action: 'add',
        label: 'internal-beta',
        userId: w.alice.id,
      });
      assert.equal(add.statusCode, 200, add.body);
      assert.equal(add.json().members.length, 1);
      const again = await o.post('/api/v1/admin/notifications/cohort', {
        action: 'add',
        label: 'internal-beta',
        userId: w.alice.id,
      });
      assert.equal(again.statusCode, 409);
      const bad = await o.post('/api/v1/admin/notifications/cohort', {
        action: 'add',
        label: 'Bad Label!',
        userId: w.alice.id,
      });
      assert.equal(bad.statusCode, 400);
      const rm = await o.post('/api/v1/admin/notifications/cohort', {
        action: 'remove',
        label: 'internal-beta',
        userId: w.alice.id,
      });
      assert.equal(rm.statusCode, 200);
      const audits = await w.s.listAudit({ resourceTypes: ['notification_cohort'], limit: 10 });
      assert.deepEqual(audits.map((a) => a.action).sort(), [
        'beta.cohort.added',
        'beta.cohort.removed',
      ]);
      assert.ok(!JSON.stringify(audits).includes(w.alice.line), 'no LINE id in audit metadata');
      await w.h.close();
    });

    it('only ACTIVE, LINE-verified accounts can join; at most five per label', async () => {
      const w = await world(makeStore);
      const o = await w.as(w.owner);
      const add = (userId: string) =>
        o.post('/api/v1/admin/notifications/cohort', {
          action: 'add',
          label: 'internal-beta',
          userId,
        });
      const suspended = await seedUser(w.s, 391, { status: 'SUSPENDED' });
      assert.equal((await add(suspended.id)).statusCode, 409);
      const users = [w.alice, w.bob];
      for (let i = 0; i < 4; i++) users.push(await seedUser(w.s, 392 + i));
      for (const u of users.slice(0, 5)) assert.equal((await add(u.id)).statusCode, 200);
      const sixth = await add((users[5] as { id: string }).id);
      assert.equal(sixth.statusCode, 409);
      assert.equal(sixth.json().error.code, 'COHORT_FULL');
      assert.equal(await w.s.countActiveCohortMembers('internal-beta'), 5);
      await w.h.close();
    });

    it('a cohort larger than approved (written outside the console) stops sending', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      for (let i = 0; i < 5; i++) await w.enrol(await seedUser(w.s, 400 + i));
      await due(w, 1);
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 0);
      assert.equal((await w.deliveries())[0]?.reasonCode, 'beta-cohort-over-limit');
      assert.equal(await control(w), 'EMERGENCY_STOP');
      await w.h.close();
    });

    it('a removed participant receives nothing more; re-adding is an explicit owner action', async () => {
      const w = await world(makeStore);
      const o = await w.as(w.owner);
      const call = (action: string) =>
        o.post('/api/v1/admin/notifications/cohort', {
          action,
          label: 'internal-beta',
          userId: w.alice.id,
        });
      assert.equal((await call('add')).statusCode, 200);
      assert.equal((await call('remove')).statusCode, 200);
      await due(w, 1);
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 0);
      assert.equal((await w.deliveries())[0]?.reasonCode, 'not-in-beta-cohort');
      await w.h.close();
    });

    it('a suspended participant is excluded by the normal send-time authorization', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 1);
      const o = await w.as(w.owner);
      const r = await o.post(`/api/v1/admin/users/${w.alice.id}/status`, { action: 'suspend' });
      assert.equal(r.statusCode, 200, r.body);
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 0);
      assert.notEqual((await w.deliveries())[0]?.status, 'ACCEPTED');
      await w.h.close();
    });

    it('a disabled private destination is not reached even for a member', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 1);
      await w.s.updateDestination(w.mine, { status: 'DISABLED' }, new Date(w.h.clock.t));
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 0);
      await w.h.close();
    });

    it('a replaced approval label starts with an empty cohort; an expired approval sends nothing', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice, 'internal-beta');
      await due(w, 2);
      w.at(HOUR_BEFORE);
      const replaced = prod(w, { label: 'internal-beta-2' }, { batchSize: 1 });
      await replaced.refreshQuota();
      await replaced.tick();
      const expired = prod(w, { until: new Date(Date.parse(HOUR_BEFORE) - MIN) }, { batchSize: 1 });
      await expired.tick();
      assert.equal(w.pusher.calls.length, 0);
      assert.deepEqual((await w.deliveries()).map((d) => d.reasonCode).sort(), [
        'not-in-beta-cohort',
        'production-window-closed',
      ]);
      await w.h.close();
    });

    it('membership persists across a worker restart', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 1);
      w.at(HOUR_BEFORE);
      const restarted = prod(w, {}, {}, w.s, 'prod-new-process');
      await restarted.refreshQuota();
      await restarted.tick();
      assert.equal(w.pusher.calls.length, 1);
      await w.h.close();
    });

    it('a participant removed after the queue item was claimed and reserved is rechecked under lock before transport', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await due(w, 1);
      w.at(HOUR_BEFORE);
      const other = await second(w);
      const e = prod(w);
      await e.refreshQuota();
      // White-box hook: the plain pre-check (before the quota reservation) sees a member; the
      // owner then removes the membership on another connection, before the send transaction.
      const internals = e as unknown as {
        cohortRefusal: (s: Store, c: unknown, locked?: unknown) => Promise<string | null>;
      };
      const original = internals.cohortRefusal.bind(e);
      let removed = false;
      internals.cohortRefusal = async (s, c, locked) => {
        const r = await original(s, c, locked);
        if (!locked && !removed) {
          assert.equal(r, null, 'member at the pre-check');
          removed = true;
          const m = await other.getCohortMember('internal-beta', w.alice.id);
          assert.ok(m);
          await other.updateCohortMember(m.id, m.version, {
            removedAt: new Date(w.h.clock.t),
            removedByUserId: w.owner.id,
            updatedAt: new Date(w.h.clock.t),
          });
        }
        return r;
      };
      await e.tick();
      assert.ok(removed, 'the send-time recheck ran');
      assert.equal(w.pusher.calls.length, 0);
      const [d] = await w.deliveries();
      assert.equal(d?.status, 'SUPPRESSED');
      assert.equal(d?.reasonCode, 'not-in-beta-cohort');
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.reserved, 0, 'reservation released');
      await w.h.close();
    });

    it('a group destination is refused for PRODUCTION even when its members are in the cohort', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await w.enrol(w.bob);
      await w.create(w.a, {
        workspaceId: w.company.id,
        visibility: 'WORKSPACE',
        destinations: [{ destinationId: w.group.id, contentPolicy: 'FULL' }],
        reminders: ONE_REMINDER,
      });
      w.at(HOUR_BEFORE);
      const e = prod(w);
      await e.refreshQuota();
      await e.tick();
      assert.equal(w.pusher.calls.length, 0);
      assert.equal((await w.deliveries())[0]?.reasonCode, 'group-not-enabled');
      await w.h.close();
    });

    it('cohort members never see each other: the participant view exposes no cohort', async () => {
      const w = await world(makeStore);
      await w.enrol(w.alice);
      await w.enrol(w.bob);
      const me = (await w.a.get('/api/v1/me')).body;
      assert.ok(!me.includes(w.bob.id) && !me.includes('internal-beta'));
      await w.h.close();
    });
  });
}
