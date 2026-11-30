/** Local MariaDB stress and invariant checks. Requires the guarded disposable FLOW test database. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { availableParallelism, cpus, release, totalmem } from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';
import { openTestStore, testStore } from '../apps/api/tests-db/support/db.js';
import { appointmentPayload, createHarness, seedUser } from '../apps/api/tests/support/harness.js';
import { fakeReader, FakePusher } from '../apps/api/tests/support/ep03.js';
import { DEFAULT_ENGINE_CONFIG, NotificationEngine } from '../apps/api/src/notifications/engine.js';

const targets = {
  smoke: { users: 10, appointments: 100, concurrent: 5 },
  small: { users: 50, appointments: 1000, concurrent: 12 },
  growth: { users: 100, appointments: 5000, concurrent: 16 },
  maximum: { users: 250, appointments: 20000, concurrent: 16 },
};
type Tier = keyof typeof targets;

async function workload(count: number, concurrency: number, fn: (i: number) => Promise<void>) {
  const latencies: number[] = [];
  const start = performance.now();
  let next = 0;
  let failed = 0;
  const failureClasses: Record<string, number> = {};
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let i = next++; i < count; i = next++) {
        const t = performance.now();
        try {
          await fn(i);
        } catch (error) {
          failed++;
          const key =
            error instanceof Error && /^[a-z-]+:[0-9]{3}:[A-Z_]+$/.test(error.message)
              ? error.message
              : 'invariant';
          failureClasses[key] = (failureClasses[key] ?? 0) + 1;
        }
        latencies.push(performance.now() - t);
      }
    }),
  );
  latencies.sort((a, b) => a - b);
  const percentile = (q: number) => Math.round(latencies[Math.ceil(q * latencies.length) - 1] ?? 0);
  return {
    count,
    concurrency,
    failed,
    failureClasses,
    requestsPerSecond: Math.round((count * 1000) / (performance.now() - start)),
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
  };
}

async function stress(tier: Tier) {
  const target = targets[tier];
  const store = await testStore();
  const h = await createHarness({
    store,
    start: Date.parse('2028-02-29T01:00:00Z'),
    logStream: {
      write(line) {
        const error = JSON.parse(line);
        if (error.msg === 'Unhandled error' || error.msg === 'Database unavailable')
          console.error(
            JSON.stringify({
              diagnostic: error.msg,
              code: error.code,
              dbCode: error.dbCode,
              writeConflict: error.writeConflict,
            }),
          );
      },
    },
  });
  const peers = await Promise.all([openTestStore(), openTestStore()]);
  try {
    const identities = [];
    for (let i = 0; i < target.users; i++) {
      const user = await seedUser(store, 18000 + i, { name: `Synthetic FLOW ${i + 1}` });
      const client = h.client();
      assert.equal((await client.login(user.token)).statusCode, 200);
      const dest = await store.getPrivateDestination(user.id);
      assert.ok(dest);
      const me = (await client.get('/api/v1/me')).json();
      const ws = me.workspaces.find((w: { kind: string }) => w.kind === 'PERSONAL');
      assert.ok(ws?.id);
      identities.push({ client, workspace: ws.id as string, dest: dest.id, target: user.line });
    }
    const ids: string[] = [];
    const create = await workload(target.appointments, target.concurrent, async (i) => {
      const owner = identities[i % identities.length]!;
      const res = await owner.client.post(
        '/api/v1/appointments',
        appointmentPayload(owner.workspace, {
          title: `Synthetic reminder ${i + 1}`,
          date: '2028-02-29',
          startTime: '10:00',
          endTime: '10:30',
          visibility: 'PRIVATE',
          reminders: [60, 30, 15].map((offsetMinutes) => ({
            kind: 'RELATIVE',
            offsetMinutes,
            enabled: true,
          })),
          destinations: [{ destinationId: owner.dest, contentPolicy: 'FULL' }],
        }),
        { 'idempotency-key': randomUUID() },
      );
      if (res.statusCode !== 201)
        throw new Error(`create:${res.statusCode}:${res.json().error?.code ?? 'UNKNOWN'}`);
      ids[i] = res.json().appointment.id;
    });
    const read = await workload(target.appointments, target.concurrent, async (i) => {
      if (!ids[i]) throw new Error('fixture');
      const owner = identities[i % identities.length]!;
      const neighbor = identities[(i + 1) % identities.length]!;
      const foreign = await neighbor.client.get(`/api/v1/appointments/${ids[i]}`);
      if (foreign.statusCode !== 404)
        throw new Error(`foreign:${foreign.statusCode}:${foreign.json().error?.code ?? 'UNKNOWN'}`);
      assert.doesNotMatch(foreign.body, /Synthetic reminder/);
      const mine = await owner.client.get(`/api/v1/appointments/${ids[i]}`);
      if (mine.statusCode !== 200)
        throw new Error(`read:${mine.statusCode}:${mine.json().error?.code ?? 'UNKNOWN'}`);
      assert.equal(mine.json().title, `Synthetic reminder ${i + 1}`);
    });
    assert.equal(create.failed, 0, JSON.stringify(create));
    assert.equal(read.failed, 0, JSON.stringify(read));

    const quota = 17;
    const pusher = new FakePusher();
    const reader = fakeReader({ limit: quota, used: 0 });
    const allowList = new Set(identities.map((u) => u.dest));
    const engines = peers.map(
      (pool, i) =>
        new NotificationEngine(
          { store: pool, clock: () => new Date(h.clock.t), pusher, reader, allowGroupPush: false },
          {
            ...DEFAULT_ENGINE_CONFIG,
            workerId: `stress-${i}`,
            batchSize: 20,
            mode: 'LIVE_TEST',
            liveTest: {
              session: 'synthetic-stress',
              cap: 100,
              until: new Date('2028-03-01T00:00:00Z'),
              allowList,
            },
          },
        ),
    );
    const start = performance.now();
    for (let sweep = 0; sweep < Math.ceil((target.appointments * 3) / 10_000); sweep++)
      await engines[0]!.tick();
    assert.equal((await store.countDeliveries({})).PENDING, target.appointments * 3);
    h.clock.t = Date.parse('2028-02-29T02:00:00Z');
    assert.equal(await engines[0]!.refreshQuota(), 'ok');
    const ticks = await Promise.all(engines.map((engine) => engine.tick()));
    const elapsedMs = Math.round(performance.now() - start);
    const ledger = await store.getQuotaMonth('2028-02');
    const queue = await store.countDeliveries({});
    assert.equal(queue.ACCEPTED, quota);
    assert.equal(ledger?.committedTotal, quota);
    assert.equal(ledger?.reserved, 0);
    assert.equal(pusher.calls.length, quota);
    assert.equal(new Set(pusher.calls.map((call) => call.retryKey)).size, quota);
    const permittedRecipients = new Set(identities.map((u) => u.target));
    assert.ok(pusher.calls.every((call) => permittedRecipients.has(call.to)));
    const accepted = await store.listDeliveries({ statuses: ['ACCEPTED'], limit: quota });
    const expectedTargets = new Map(identities.map((u) => [u.dest, u.target]));
    assert.ok(
      accepted.every((row) =>
        pusher.calls.some(
          (call) =>
            call.retryKey === row.retryKey && call.to === expectedTargets.get(row.destinationId),
        ),
      ),
    );
    assert.equal(
      Object.values(queue).reduce((sum, value) => sum + (value ?? 0), 0),
      target.appointments * 3,
    );

    return {
      tier,
      target,
      create,
      readPairs: read,
      workers: ticks.map((t) => ({ claimed: t.claimed, outcomes: t.outcomes })),
      elapsedMs,
      queue,
      fakeProviderCalls: pusher.calls.length,
      processRssMiB: Math.round(process.memoryUsage().rss / 2 ** 20),
    };
  } finally {
    await h.close();
    await Promise.all(peers.map((peer) => peer.close()));
    await store.close();
  }
}

const tier = process.argv[2];
if (tier === 'cleanup') {
  const store = await testStore();
  assert.deepEqual(await store.countDeliveries({}), {});
  await store.close();
  console.log('Disposable FLOW test database fixtures cleared.');
} else {
  if (tier !== 'smoke' && tier !== 'small' && tier !== 'growth' && tier !== 'maximum')
    throw new Error('Specify smoke, small, growth, maximum or cleanup.');
  const result = await stress(tier);
  const evidence = {
    platform: process.platform,
    os: release(),
    node: process.version,
    cpu: cpus()[0]?.model,
    parallelism: availableParallelism(),
    systemMemoryGiB: Math.round(totalmem() / 2 ** 30),
    ...result,
  };
  const evidenceDirectory = process.env.FLOW_QA_EVIDENCE_DIR ?? '.qa/ep04';
  await mkdir(evidenceDirectory, { recursive: true });
  await writeFile(`${evidenceDirectory}/stress-${tier}.json`, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
  // The verifier immediately uses the synthetic snapshot for the restore drill, then resets it.
}
