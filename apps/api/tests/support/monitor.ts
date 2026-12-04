/**
 * EP05 FLOW monitor (AUD-004) — shared by the MemoryStore and MariaDB suites. Every failed
 * condition is simulated with the worker stopped or faked; no real LINE message is sent.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OperationsService } from '../../src/domain/operations.js';
import { DestinationService } from '../../src/domain/destinations.js';
import type { Actor } from '../../src/domain/policy.js';
import type { LineMessagingReader } from '../../src/line/messaging.js';
import { alertRetryKey, MAX_ALERTS_PER_DAY, sendOwnerAlerts } from '../../src/ops/alerts.js';
import { type HostFacts, runMonitor } from '../../src/ops/monitor.js';
import type { HeartbeatRow, Store } from '../../src/store/types.js';
import { FakePusher, fakeReader } from './ep03.js';
import { seedUser } from './harness.js';

type StoreFactory = () => Promise<Store>;
const NOW = new Date('2026-12-05T03:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const owner = { user: { status: 'ACTIVE', globalRole: 'OWNER' }, memberships: new Map() };

/** A healthy, idle production host: worker DISABLED, control EMERGENCY_STOP, fresh backup. */
const healthy = (): HostFacts => ({
  collectedAt: NOW.toISOString(),
  worker: { status: 'online', restarts: 0, mode: 'DISABLED', label: null },
  expectedMode: 'DISABLED',
  backup: {
    latestBackupAt: ago(3 * 3_600_000).toISOString(),
    lastRunAt: ago(3 * 3_600_000).toISOString(),
    lastResult: 0,
  },
  disks: [{ drive: 'D:', freeGB: 500 }],
  clock: { offsetSeconds: 0.01, service: 'Running' },
  previousRun: { at: ago(5 * 60_000).toISOString(), exitCode: 0 },
});

function beat(
  mode: HeartbeatRow['mode'],
  lastBeatAt: Date,
  extra: Partial<HeartbeatRow> = {},
): HeartbeatRow {
  return {
    workerId: 'w-monitor',
    startedAt: ago(3_600_000),
    lastBeatAt,
    stoppedAt: null,
    mode,
    version: 't',
    ticks: 10,
    lastTickAt: lastBeatAt,
    lastTickMs: 5,
    lastReconcileAt: null,
    lastProviderSuccessAt: null,
    lastErrorClass: null,
    liveTestCap: null,
    liveTestUntil: null,
    liveSession: null,
    allowListSize: null,
    clockStatus: null,
    clockCheckedAt: null,
    clockOffsetMs: null,
    ...extra,
  };
}

async function setup(makeStore: StoreFactory, used = 1) {
  const store = await makeStore();
  await store.ensureControl({
    id: 'global',
    state: 'EMERGENCY_STOP',
    reason: 'EP05 initial deployment state',
    changedByUserId: null,
    changedAt: ago(24 * 3_600_000),
    quarantineBefore: null,
    version: 4,
    updatedAt: ago(24 * 3_600_000),
  });
  const ledger = await store.lockQuotaMonth('2026-12', NOW);
  await store.updateQuotaMonth(ledger.month, {
    committedTotal: 1,
    committedSinceRead: 1,
    updatedAt: NOW,
  });
  await store.upsertHeartbeat(beat('DISABLED', ago(20_000)));
  const quota = { limit: 300, used, fail: false };
  return { store, quota, reader: fakeReader(quota) as LineMessagingReader };
}

const levels = (r: { checks: { name: string; level: string }[] }) =>
  Object.fromEntries(r.checks.map((c) => [c.name, c.level]));

export function defineMonitor(name: string, makeStore: StoreFactory) {
  describe(`EP05 FLOW monitor (${name})`, () => {
    it('a healthy idle host: no incident, no alert, nothing contained', async () => {
      const { store, reader } = await setup(makeStore);
      const r = await runMonitor({ store, reader, now: NOW, facts: healthy() });
      assert.deepEqual(r.alerts, []);
      assert.equal(r.contained, false);
      assert.ok(['OK', 'INFO'].includes(r.level), JSON.stringify(r.checks));
      assert.equal(levels(r)['delivery.control'], 'INFO');
      assert.deepEqual(await store.listIncidents({ status: 'OPEN', limit: 10 }), []);
      assert.ok((await store.listMonitorChecks()).some((c) => c.name === 'monitor.run'));
    });

    it('worker stopped and stale heartbeat: WARNING incidents and alerts, sending not touched', async () => {
      const { store, reader } = await setup(makeStore);
      await store.upsertHeartbeat(beat('DISABLED', ago(10 * 60_000)));
      const facts = {
        ...healthy(),
        worker: { status: 'stopped', restarts: 3, mode: 'DISABLED', label: null },
      };
      const r = await runMonitor({ store, reader, now: NOW, facts });
      assert.equal(levels(r)['worker.process'], 'WARNING');
      assert.equal(levels(r)['worker.heartbeat'], 'WARNING');
      assert.deepEqual(r.alerts.map((a) => a.check).sort(), ['worker.heartbeat', 'worker.process']);
      assert.equal(r.contained, false);
      assert.equal((await store.getControl())?.version, 4, 'control untouched by a WARNING');
    });

    it('clock synchronization failure is a WARNING', async () => {
      const { store, reader } = await setup(makeStore);
      const r = await runMonitor({
        store,
        reader,
        now: NOW,
        facts: { ...healthy(), clock: { offsetSeconds: 3.2, service: 'Running' } },
      });
      assert.equal(levels(r).clock, 'WARNING');
      const stopped = await runMonitor({
        store,
        reader,
        now: NOW,
        facts: { ...healthy(), clock: { offsetSeconds: null, service: 'Stopped' } },
      });
      assert.equal(levels(stopped).clock, 'WARNING');
    });

    it('a LINE quota discrepancy (messages FLOW did not send) is CRITICAL and contained once', async () => {
      const { store, reader, quota } = await setup(makeStore, 1);
      // Resume so there is something to contain.
      const c = await store.getControl();
      await store.updateControl(c?.version ?? 0, {
        state: 'RUNNING',
        changedAt: ago(60_000),
        updatedAt: ago(60_000),
      });
      quota.used = 5;
      const r = await runMonitor({ store, reader, now: NOW, facts: healthy() });
      assert.equal(levels(r)['quota.line'], 'CRITICAL');
      assert.equal(r.contained, true);
      assert.equal((await store.getControl())?.state, 'EMERGENCY_STOP');
      const audits = await store.listAudit({ resourceTypes: ['notification_control'], limit: 10 });
      assert.ok(audits.some((a) => (a.metadata as { kind?: string } | null)?.kind === 'monitor'));
      await store.upsertHeartbeat(beat('DISABLED', new Date(NOW.getTime() + 290_000)));
      const again = await runMonitor({
        store,
        reader,
        now: new Date(NOW.getTime() + 300_000),
        facts: healthy(),
      });
      assert.equal(again.contained, false, 'already stopped: no second trip');
      assert.deepEqual(again.alerts, [], 'deduplicated');
      const open = await store.listIncidents({ status: 'OPEN', limit: 10 });
      assert.equal(open.length, 1);
      assert.equal(open[0]?.occurrences, 2);
      assert.equal(open[0]?.contained, true);
      // A small gap is a WARNING only.
      quota.used = 2;
    });

    it('backup failure, missing backup and stale backup are WARNINGs', async () => {
      const { store, reader } = await setup(makeStore);
      const base = healthy();
      const failed = await runMonitor({
        store,
        reader,
        now: NOW,
        facts: { ...base, backup: { ...base.backup!, lastResult: 4 } },
      });
      assert.equal(levels(failed).backup, 'WARNING');
      const missing = await runMonitor({
        store,
        reader,
        now: NOW,
        facts: { ...base, backup: null },
      });
      assert.equal(levels(missing).backup, 'WARNING');
      const stale = await runMonitor({
        store,
        reader,
        now: NOW,
        facts: {
          ...base,
          backup: {
            latestBackupAt: ago(30 * 3_600_000).toISOString(),
            lastRunAt: null,
            lastResult: 0,
          },
        },
      });
      assert.equal(levels(stale).backup, 'WARNING');
      assert.equal(
        (await store.listIncidents({ status: 'OPEN', limit: 10 })).length,
        1,
        'one incident per check',
      );
    });

    it('a failed previous monitor run and a monitor that stopped running are visible', async () => {
      const { store, reader } = await setup(makeStore);
      const r = await runMonitor({
        store,
        reader,
        now: NOW,
        facts: { ...healthy(), previousRun: { at: ago(300_000).toISOString(), exitCode: 1 } },
      });
      assert.equal(levels(r)['monitor.previous'], 'WARNING');
      const ops = new OperationsService(
        store,
        () => new Date(NOW.getTime() + 30 * 60_000),
        new DestinationService(store, () => NOW),
        null,
        { login: true, messagingRead: false, webhook: false },
        't',
      );
      const status = await ops.monitor.status(owner as unknown as Actor);
      assert.equal(status.stale, true);
      assert.equal(status.level, 'UNKNOWN');
      const fresh = new OperationsService(
        store,
        () => NOW,
        new DestinationService(store, () => NOW),
        null,
        { login: true, messagingRead: false, webhook: false },
        't',
      );
      assert.equal((await fresh.monitor.status(owner as unknown as Actor)).stale, false);
    });

    it('recovery closes the incident but never resumes sending', async () => {
      const { store, reader, quota } = await setup(makeStore);
      const c = await store.getControl();
      await store.updateControl(c?.version ?? 0, {
        state: 'RUNNING',
        changedAt: ago(60_000),
        updatedAt: ago(60_000),
      });
      quota.used = 9;
      await runMonitor({ store, reader, now: NOW, facts: healthy() });
      assert.equal((await store.getControl())?.state, 'EMERGENCY_STOP');
      quota.used = 1;
      const later = new Date(NOW.getTime() + 600_000);
      await store.upsertHeartbeat(beat('DISABLED', new Date(later.getTime() - 10_000)));
      const r = await runMonitor({ store, reader, now: later, facts: healthy() });
      assert.deepEqual(r.resolved, ['quota.line']);
      assert.equal((await store.listIncidents({ status: 'OPEN', limit: 10 })).length, 0);
      assert.equal((await store.getControl())?.state, 'EMERGENCY_STOP', 'only the owner resumes');
    });

    it('an unapproved sending worker and uncertain deliveries are CRITICAL; unknown facts never contain', async () => {
      const { store, reader } = await setup(makeStore);
      const c = await store.getControl();
      await store.updateControl(c?.version ?? 0, {
        state: 'RUNNING',
        changedAt: ago(60_000),
        updatedAt: ago(60_000),
      });
      await store.upsertHeartbeat(
        beat('PRODUCTION', ago(10_000), {
          liveSession: 'x',
          liveTestUntil: ago(-86_400_000 * 5),
          liveTestCap: 200,
          clockStatus: 'healthy',
        }),
      );
      const unknown = await runMonitor({
        store,
        reader,
        now: NOW,
        facts: { ...healthy(), expectedMode: undefined },
      });
      assert.equal(levels(unknown)['worker.mode'], 'UNKNOWN');
      assert.equal(unknown.contained, false);
      const r = await runMonitor({ store, reader, now: NOW, facts: healthy() });
      assert.equal(levels(r)['worker.mode'], 'CRITICAL');
      assert.equal(r.contained, true);
    });

    it('PRODUCTION approval close to expiry is a WARNING', async () => {
      const { store, reader } = await setup(makeStore);
      await store.upsertHeartbeat(
        beat('PRODUCTION', ago(10_000), {
          liveSession: 'internal-beta-1',
          liveTestUntil: new Date(NOW.getTime() + 20 * 3_600_000),
          liveTestCap: 200,
          clockStatus: 'healthy',
        }),
      );
      const r = await runMonitor({
        store,
        reader,
        now: NOW,
        facts: {
          ...healthy(),
          expectedMode: 'PRODUCTION',
          worker: { status: 'online', restarts: 0, mode: 'PRODUCTION', label: 'internal-beta-1' },
        },
      });
      assert.equal(levels(r)['production.authorization'], 'WARNING');
      assert.equal(levels(r)['worker.mode'], 'OK');
      assert.equal(r.contained, false);
    });

    it('owner alerts: bounded, deterministic, quota-reserved, only to the owner private chat', async () => {
      const store = await makeStore();
      const o = await seedUser(store, 501, { globalRole: 'OWNER' });
      await seedUser(store, 502);
      const pusher = new FakePusher();
      const quota = { limit: 300, used: 10, fail: false };
      const reader = fakeReader(quota) as LineMessagingReader;
      const alerts = [];
      for (let i = 0; i < 7; i++) {
        const id = `00000000-0000-4000-8000-00000000000${i}`;
        await store.insertIncident({
          id,
          checkName: `c${i}`,
          level: 'WARNING',
          status: 'OPEN',
          detail: 'd',
          openedAt: NOW,
          lastSeenAt: NOW,
          occurrences: 1,
          contained: false,
          alertedAt: null,
          resolvedAt: null,
        });
        alerts.push({
          check: `c${i}`,
          level: 'WARNING' as const,
          detail: 'd',
          incidentId: id,
          kind: 'opened' as const,
        });
      }
      const r = await sendOwnerAlerts({
        store,
        pusher,
        reader,
        now: NOW,
        alerts,
        safetyReserve: 30,
      });
      assert.equal(r.sent, MAX_ALERTS_PER_DAY);
      assert.equal(pusher.calls.length, MAX_ALERTS_PER_DAY);
      assert.ok(pusher.calls.every((c) => c.to === o.line));
      assert.ok(!JSON.stringify(pusher.calls).includes('"d"'), 'no incident detail in the text');
      assert.equal((await store.getQuotaMonth('2026-12'))?.committedTotal, MAX_ALERTS_PER_DAY);
      const d = await store.getDestinationByTarget(o.line);
      assert.equal(pusher.calls[0]?.retryKey, alertRetryKey(alerts[0]!.incidentId, d!.id));
      // Reserve: nothing when LINE would fall inside the protected reserve.
      const later = new Date(NOW.getTime() + 25 * 3_600_000);
      quota.used = 275;
      const blocked = await sendOwnerAlerts({
        store,
        pusher,
        reader,
        now: later,
        alerts: alerts.slice(5),
        safetyReserve: 30,
      });
      assert.equal(blocked.sent, 0);
      assert.ok(blocked.skipped.some((s) => s.includes('reserve')));
    });
  });
}

export function defineMonitorApi(name: string, makeStore: StoreFactory) {
  describe(`EP05 monitor status in the Owner Console (${name})`, () => {
    it('owner only', async () => {
      const { world } = await import('./ep03.js');
      const w = await world(makeStore);
      assert.equal((await w.a.get('/api/v1/admin/monitor')).statusCode, 404);
      const o = await w.as(w.owner);
      const r = await o.get('/api/v1/admin/monitor');
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.json().stale, true, 'never ran → stale/UNKNOWN, not "healthy"');
      await w.h.close();
    });
  });
}
