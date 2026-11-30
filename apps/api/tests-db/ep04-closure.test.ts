import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { IdentityService } from '../src/domain/identity.js';
import { loadActor } from '../src/http/context.js';
import { unambiguousQuotaMonth } from '../src/notifications/engine.js';
import { world } from '../tests/support/ep03.js';
import {
  createHarness,
  fakeVerifier,
  seedUser,
  seedWorkspace,
  type Client,
} from '../tests/support/harness.js';
import { openTestStore, testStore } from './support/db.js';

const fire = '2026-11-26T11:00:00.000Z';
const minute = 60_000;

it('EP04 S1 hidden bill and event make no difference to filtered rows, paging or aggregates', async (t) => {
  const w = await world(testStore);
  t.after(() => w.h.close());
  const adminUser = await seedUser(w.s, 304, { globalRole: 'ADMIN' });
  const owner = await w.as(w.owner);
  const admin = await w.as(adminUser);
  const bob = await w.as(w.bob);
  const ownerWs = (await w.s.listMembershipsForUser(w.owner.id, ['ACTIVE']))[0]!.workspaceId;
  const ownerDest = (await w.s.getPrivateDestination(w.owner.id))!.id;
  const oneReminder = [{ kind: 'RELATIVE', offsetMinutes: 60, enabled: true }];
  const visible = await w.create(owner, {
    workspaceId: ownerWs,
    title: 'เจ้าของเห็นรายการนี้',
    destinations: [{ destinationId: ownerDest, contentPolicy: 'FULL' }],
    reminders: oneReminder,
  });
  const e = w.engine('DISABLED');
  await e.tick();
  const activity = '/api/v1/admin/activity?from=2026-11-26&to=2026-11-29';
  const delivery = '/api/v1/admin/notifications/deliveries?limit=1';
  const appointment = '/api/v1/appointments?from=2026-11-26&to=2026-11-29&limit=1';
  const common = [
    appointment,
    appointment + '&offset=1',
    appointment + '&kind=BILL',
    appointment + '&kind=EVENT',
    appointment + '&workspaceId=' + w.company.id,
    appointment + '&q=' + encodeURIComponent('เนื้อหาลับ'),
    '/api/v1/admin/audit?limit=1',
    '/api/v1/admin/audit?limit=1&offset=1',
    '/api/v1/admin/overview',
    '/api/v1/calendar?from=2026-11-26&to=2026-11-29',
  ];
  const paths = [
    ...common,
    activity + '&limit=1',
    activity + '&limit=1&offset=1',
    activity + '&status=SCHEDULED',
    activity + '&status=CANCELLED',
    activity + '&workspaceId=' + w.company.id,
    activity + '&workspaceId=' + w.personal,
    '/api/v1/admin/activity?from=2026-11-27&to=2026-11-27&limit=1',
    delivery,
    delivery + '&offset=1',
    delivery + '&status=PENDING',
    delivery + '&status=ACCEPTED',
    delivery + '&status=IN_PROGRESS',
    delivery + '&from=2026-11-27&to=2026-11-27',
    '/api/v1/admin/notifications',
    '/api/v1/admin/notifications/plan?hours=48',
    '/api/v1/admin/health',
    '/api/v1/admin/quota',
  ];
  async function snapshot(client: Client, urls: string[]) {
    return Promise.all(
      urls.map(async (url) => {
        const response = await client.get(url);
        const body = response.json();
        if (body.error?.requestId) delete body.error.requestId;
        if (body.database) delete body.database.latencyMs;
        return { status: response.statusCode, body };
      }),
    );
  }
  const ownActivity = await owner.get(activity + '&limit=1');
  assert.equal(ownActivity.statusCode, 200);
  assert.equal(ownActivity.json().items[0]?.title, 'เจ้าของเห็นรายการนี้');
  const ownQueue = await owner.get(delivery + '&status=IN_PROGRESS');
  assert.equal(ownQueue.statusCode, 200);
  assert.equal(ownQueue.json().items[0]?.title, 'เจ้าของเห็นรายการนี้');
  const before = await Promise.all([
    snapshot(owner, paths),
    snapshot(admin, paths),
    snapshot(bob, common),
  ]);
  const bill = await w.create(w.a, {
    workspaceId: w.company.id,
    kind: 'BILL',
    title: 'เนื้อหาลับ บิล',
    notes: 'บันทึกลับ',
    bill: { amount: '9876' },
    allDay: true,
    startTime: null,
    endTime: null,
    reminders: [{ kind: 'CALENDAR', dayOffset: -1, localTime: '18:12', enabled: true }],
  });
  const event = await w.create(w.a, {
    title: 'เนื้อหาลับ นัดหมาย',
    startTime: '09:15',
    reminders: oneReminder,
  });
  await e.tick();
  await w.s.updateDelivery(
    (await w.deliveries(bill.id))[0]!.id,
    { statuses: ['PENDING'] },
    { status: 'ACCEPTED', acceptedAt: new Date(w.h.clock.t), estimatedCost: 1 },
  );
  assert.deepEqual(
    await Promise.all([snapshot(owner, paths), snapshot(admin, paths), snapshot(bob, common)]),
    before,
  );
  assert.equal((await owner.get('/api/v1/appointments/' + visible.id)).statusCode, 200);
  for (const client of [admin, owner, bob]) {
    assert.equal((await client.get('/api/v1/appointments/' + bill.id)).statusCode, 404);
    assert.equal((await client.get('/api/v1/appointments/' + event.id)).statusCode, 404);
  }
  assert.equal((await w.a.get('/api/v1/appointments/' + bill.id)).json().bill.amount, '9876.00');
});

it('EP04 S2 concurrent offboarding rolls back atomically and committed revocation fences claims and grants', async (t) => {
  const w = await world(testStore);
  const second = await openTestStore();
  const worker = await openTestStore();
  t.after(async () => {
    await w.h.close();
    await second.close();
    await worker.close();
  });
  const owner = await w.as(w.owner);
  const target = await w.as(w.bob);
  const at = () => new Date(w.h.clock.t);
  assert.equal(
    (await owner.put(`/api/v1/admin/destinations/${w.group.id}/grants/${w.bob.id}`, {})).statusCode,
    200,
  );
  const only = await w.create(target, {
    workspaceId: w.company.id,
    visibility: 'WORKSPACE',
    destinations: [{ destinationId: w.group.id, contentPolicy: 'FULL' }],
    reminders: [{ kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true }],
  });
  const e = w.engine('LIVE_TEST', {}, worker, 'closure-worker');
  w.at(fire);
  assert.equal((await owner.login(w.owner.token)).statusCode, 200);
  assert.equal((await target.login(w.bob.token)).statusCode, 200);
  const oldSession = target.cookie;
  await e.materialize(at());
  await e.refreshQuota();
  const actor = (await loadActor(second, w.owner.id))!;
  await assert.rejects(
    second.transaction(async (tx) => {
      await new IdentityService(tx, at, null).setUserStatus(actor, w.bob.id, 'revoke');
      throw new Error('transaction rollback fixture');
    }),
    /rollback fixture/,
  );
  assert.equal((await target.get('/api/v1/me')).statusCode, 200);
  assert.equal((await w.s.getMember(w.company.id, w.bob.id))?.status, 'ACTIVE');
  assert.equal((await w.s.listDestinationGrants({ userId: w.bob.id })).length, 1);
  assert.equal((await w.deliveries(only.id))[0]?.status, 'PENDING');

  let reached!: () => void;
  const reserved = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let continueDispatch!: () => void;
  const afterRevocation = new Promise<void>((resolve) => {
    continueDispatch = resolve;
  });
  const transaction = worker.transaction.bind(worker);
  let paused = false;
  worker.transaction = async (work) => {
    const result = await transaction(work);
    if (!paused && (await w.deliveries(only.id))[0]?.status === 'SENDING') {
      paused = true;
      reached();
      await afterRevocation;
    }
    return result;
  };
  const ticking = e.tick();
  try {
    await Promise.race([
      reserved,
      ticking.then(() => assert.fail('reservation was never reached')),
    ]);
    let revoked!: () => void;
    const inside = new Promise<void>((resolve) => {
      revoked = resolve;
    });
    let commit!: () => void;
    const commitRevocation = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const lifecycle = second.transaction(async (tx) => {
      await new IdentityService(tx, at, null).setUserStatus(actor, w.bob.id, 'revoke');
      revoked();
      await commitRevocation;
    });
    await Promise.race([inside, lifecycle.then(() => assert.fail('revocation was never reached'))]);
    let entered!: () => void;
    const began = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = w.s.transaction.bind(w.s);
    w.s.transaction = (fn) =>
      original(async (tx) => {
        entered();
        return fn(tx);
      });
    const staleGrant = owner.put(`/api/v1/admin/destinations/${w.group.id}/grants/${w.bob.id}`, {});
    try {
      await Promise.race([
        began,
        staleGrant.then(() => assert.fail('grant did not start a transaction')),
      ]);
      assert.equal(
        (await target.get('/api/v1/me')).statusCode,
        200,
        'uncommitted revocation is invisible',
      );
    } finally {
      commit();
    }
    await lifecycle;
    w.s.transaction = original;
    const denied = await staleGrant;
    assert.equal(denied.statusCode, 400, denied.body);
    assert.equal((await target.get('/api/v1/me')).statusCode, 401);
    const rejectedMembership = await owner.put(`/api/v1/admin/users/${w.bob.id}/memberships`, {
      workspaceId: w.company.id,
      role: 'MEMBER',
    });
    assert.equal(rejectedMembership.statusCode, 409);
    const reviewed = await seedWorkspace(w.s, 'พื้นที่ทบทวน', 'CUSTOM', [
      { userId: w.owner.id, role: 'ADMIN' },
    ]);
    const reactivation = await owner.post(`/api/v1/admin/users/${w.bob.id}/status`, {
      action: 'reactivate',
      assignments: [{ workspaceId: reviewed.id, role: 'MEMBER' }],
    });
    assert.equal(reactivation.statusCode, 200, reactivation.body);
    assert.equal(target.cookie, oldSession);
    assert.equal((await target.get('/api/v1/me')).statusCode, 401);
    assert.equal((await w.s.getMember(w.company.id, w.bob.id))?.status, 'REMOVED');
    assert.equal((await w.s.getMember(reviewed.id, w.bob.id))?.status, 'ACTIVE');
    assert.deepEqual(await w.s.listDestinationGrants({ userId: w.bob.id }), []);
  } finally {
    continueDispatch();
    await ticking;
  }
  assert.equal(w.pusher.calls.length, 0);
  assert.equal((await w.deliveries(only.id))[0]?.status, 'SUPPRESSED');
  assert.equal((await w.s.getQuotaMonth('2026-11'))?.reserved, 0);
});

it('EP04 S2 downgrading to viewer drops the group grant and retires queued work', async (t) => {
  const w = await world(testStore);
  t.after(() => w.h.close());
  const owner = await w.as(w.owner);
  const target = await w.as(w.bob);
  const url = `/api/v1/admin/users/${w.bob.id}/memberships`;
  const grant = `/api/v1/admin/destinations/${w.group.id}/grants/${w.bob.id}`;
  assert.equal((await owner.put(grant, {})).statusCode, 200);
  const a = await w.create(target, {
    workspaceId: w.company.id,
    visibility: 'WORKSPACE',
    destinations: [{ destinationId: w.group.id, contentPolicy: 'FULL' }],
    reminders: [{ kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true }],
  });
  const e = w.engine();
  await e.tick();
  assert.equal((await w.deliveries(a.id))[0]?.status, 'PENDING');
  assert.equal(
    (await owner.put(url, { workspaceId: w.company.id, role: 'VIEWER' })).statusCode,
    200,
  );
  assert.deepEqual(await w.s.listDestinationGrants({ userId: w.bob.id }), []);
  assert.equal((await w.deliveries(a.id))[0]?.reasonCode, 'destination-not-authorized');
  assert.equal(
    (await owner.put(url, { workspaceId: w.company.id, role: 'MEMBER' })).statusCode,
    200,
  );
  w.at(fire);
  await e.refreshQuota();
  await e.tick();
  assert.equal((await w.deliveries(a.id))[0]?.status, 'SUPPRESSED');
  assert.equal(w.pusher.calls.length, 0);
});

it('EP04 S3 verified bearer replay is ordinary only across sessions, owners and lifecycle changes', async (t) => {
  const db = await testStore();
  const second = await openTestStore();
  const clock = Date.parse(fire);
  const owner = await seedUser(db, 350, { globalRole: 'OWNER' });
  const other = await seedUser(db, 351, { globalRole: 'OWNER' });
  const proofs = new Map<string, { token: string; iat: number; exp: number }>();
  const issue = (user: typeof owner, date: number, expire = date + 3_600_000) => {
    const id = randomUUID();
    proofs.set(id, { token: user.token, iat: date / 1000, exp: expire / 1000 });
    return id;
  };
  let simulated = clock;
  const verifier = {
    async verify(token: string) {
      const proof = proofs.get(token);
      if (!proof) return { ok: false, reason: 'invalid' } as const;
      if (proof.exp * 1000 <= simulated) return { ok: false, reason: 'expired' } as const;
      const verified = await fakeVerifier.verify(proof.token);
      if (verified.ok) Object.assign(verified.identity, { iat: proof.iat, exp: proof.exp });
      return verified;
    },
  };
  const a = await createHarness({ store: db, start: clock, verifier });
  const b = await createHarness({ store: second, start: clock, verifier });
  t.after(async () => {
    await a.close();
    await b.close();
    await second.close();
  });
  const at = (next: number) => {
    simulated = next;
    a.clock.t = b.clock.t = next;
  };
  const control = (c: Client, action: 'pause' | 'resume') =>
    c.post('/api/v1/admin/notifications/control', { action, reason: 'การทดสอบ EP04' });
  const login = issue(owner, clock);
  const competing = [a.client(), b.client()];
  assert.deepEqual(
    (await Promise.all(competing.map((c) => c.login(login)))).map((r) => r.statusCode),
    [200, 200],
  );
  const first = await Promise.all(competing.map((c) => control(c, 'pause')));
  assert.deepEqual(first.map((r) => r.statusCode).sort(), [200, 403]);
  const winner = competing[first.findIndex((r) => r.statusCode === 200)]!;
  const staleCookie = winner.cookie;
  const repeated = await winner.login(login);
  assert.equal(repeated.statusCode, 200);
  assert.equal(repeated.json().recentLineLogin, false);
  assert.notEqual(winner.cookie, staleCookie);
  assert.equal((await control(winner, 'resume')).json().error.code, 'REAUTH_REQUIRED');

  at(clock + 1000);
  const legitimate = issue(owner, clock + 1000);
  const fresh = await winner.login(legitimate);
  assert.equal(fresh.statusCode, 200);
  assert.equal(fresh.json().recentLineLogin, true);
  assert.equal((await control(winner, 'resume')).statusCode, 200);
  const holder = b.client();
  assert.equal((await holder.login(issue(other, clock + 1000))).statusCode, 200);
  assert.equal(
    (await control(holder, 'pause')).statusCode,
    200,
    'one user cannot consume another user’s proof',
  );
  const replay = b.client();
  replay.cookie = holder.cookie;
  assert.equal((await replay.login(legitimate)).statusCode, 200);
  assert.equal((await control(replay, 'resume')).json().error.code, 'REAUTH_REQUIRED');
  assert.equal((await holder.get('/api/auth/session')).statusCode, 200);
  assert.equal((await winner.post('/api/auth/logout', {})).statusCode, 200);
  assert.equal((await winner.login(legitimate)).statusCode, 200);
  assert.equal((await control(winner, 'resume')).json().error.code, 'REAUTH_REQUIRED');

  at(clock + 2000);
  const status = `/api/v1/admin/users/${owner.id}/status`;
  assert.equal((await holder.post(status, { action: 'suspend' })).statusCode, 200);
  assert.equal((await winner.get('/api/auth/session')).statusCode, 401);
  const suspended = issue(owner, clock + 2000);
  assert.equal((await winner.login(suspended)).json().state, 'suspended');
  at(clock + 3000);
  assert.equal((await holder.post(status, { action: 'reinstate' })).statusCode, 200);
  assert.equal((await winner.get('/api/auth/session')).statusCode, 401);
  assert.equal((await winner.login(suspended)).statusCode, 200);
  assert.equal((await control(winner, 'resume')).json().error.code, 'REAUTH_REQUIRED');
  at(clock + 4000);
  assert.equal((await winner.login(issue(owner, clock + 4000, clock + 3000))).statusCode, 401);
  assert.equal((await winner.login(issue(owner, clock + 4000))).statusCode, 200);
  assert.equal((await control(winner, 'resume')).statusCode, 200);
  const future = issue(owner, clock + 5000);
  const futureHolder = b.client();
  assert.equal((await futureHolder.login(future)).json().recentLineLogin, false);
  at(clock + 5000);
  assert.equal((await futureHolder.login(future)).json().recentLineLogin, false);
});

it('EP04 R4 provider lag, stale and regressing reports preserve the single local commitment', async (t) => {
  const w = await world(testStore);
  const pool = await openTestStore();
  t.after(async () => {
    await w.h.close();
    await pool.close();
  });
  await w.create(w.a);
  const a = w.engine();
  const b = w.engine('LIVE_TEST', {}, pool, 'other-quota-worker');
  w.at(fire);
  w.quota.limit = 2;
  assert.equal(await a.refreshQuota(), 'ok');
  await a.tick();
  assert.equal(w.pusher.calls.length, 1);
  w.h.clock.t += 16 * minute;
  w.quota.fail = true;
  assert.equal(await b.refreshQuota(), 'unavailable');
  const stale = await w.s.getQuotaMonth('2026-11');
  assert.equal(stale?.providerReadAt?.getTime(), Date.parse(fire));
  w.quota.fail = false;
  assert.equal(await b.refreshQuota(), 'ok');
  assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedSinceRead, 1);
  w.quota.used = 1;
  assert.deepEqual(await Promise.all([a.refreshQuota(), b.refreshQuota()]), ['ok', 'ok']);
  w.quota.used = 0;
  assert.equal(await a.refreshQuota(), 'ok');
  const reconciled = await w.s.getQuotaMonth('2026-11');
  assert.equal(reconciled?.providerUsed, 1);
  assert.equal(reconciled?.committedTotal, 1);
  assert.equal(reconciled?.committedSinceRead, 1);
  assert.equal(reconciled?.reserved, 0);
});

it('EP04 R4 cross-month recovery settles the original reservation and requires a new safe reading', async (t) => {
  const w = await world(testStore);
  const pool = await openTestStore();
  t.after(async () => {
    await w.h.close();
    await pool.close();
  });
  const lastSafe = new Date('2026-11-30T09:59:59.000Z');
  const firstUnsafe = new Date('2026-11-30T10:00:00.000Z');
  const lastUnsafe = new Date('2026-12-01T11:59:59.000Z');
  const firstSafe = new Date('2026-12-01T12:00:00.000Z');
  assert.equal(unambiguousQuotaMonth(lastSafe, lastSafe), '2026-11');
  assert.equal(unambiguousQuotaMonth(lastSafe, firstUnsafe), null);
  assert.equal(unambiguousQuotaMonth(lastUnsafe, lastUnsafe), null);
  assert.equal(unambiguousQuotaMonth(firstSafe, firstSafe), '2026-12');
  const a = await w.create(w.a);
  const e = w.engine();
  w.at(fire);
  await e.materialize(new Date(fire));
  const row = (await w.deliveries(a.id))[0]!;
  w.h.clock.t = +lastSafe;
  assert.equal(await e.refreshQuota(), 'ok');
  await w.s.transaction(async (tx) => {
    await tx.lockQuotaMonth('2026-11', lastSafe);
    await tx.updateQuotaMonth('2026-11', { reserved: 1 });
    await tx.updateDelivery(
      row.id,
      { statuses: ['PENDING'] },
      {
        status: 'SENDING',
        quotaMonth: '2026-11',
        reservedCost: 1,
        estimatedCost: 1,
        firstAttemptAt: lastSafe,
        attempts: 1,
        leaseOwner: 'abrupt-exit',
        leaseUntil: new Date(+firstUnsafe + minute),
        expiresAt: new Date(+firstSafe + minute),
      },
    );
  });
  const restart = w.engine('LIVE_TEST', {}, pool, 'rollover-worker');
  w.h.clock.t = +lastUnsafe;
  assert.equal(await restart.refreshQuota(), 'unavailable');
  assert.equal(await restart.recoverLeases(lastUnsafe), 1);
  assert.equal((await w.s.getDelivery(row.id))?.status, 'DELIVERY_UNCERTAIN');
  assert.equal((await w.s.getQuotaMonth('2026-11'))?.reserved, 0);
  assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 1);
  assert.equal(await w.s.getQuotaMonth('2026-12'), null);
  w.h.clock.t = +firstSafe;
  assert.equal(await restart.refreshQuota(), 'ok');
  assert.equal((await w.s.getQuotaMonth('2026-12'))?.committedTotal, 0);
  assert.equal((await w.s.getQuotaMonth('2026-12'))?.providerUsed, 0);
  assert.equal(w.pusher.calls.length, 0);
});
