/** EP05 owner-approved production canary: preflight gates and the sanitized ledger view. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canaryPreflight, canaryStatus } from '../src/deployment/canary.js';
import { LineApiError, type LineMessagingReader } from '../src/line/messaging.js';
import { MemoryStore } from '../src/store/memory.js';
import type { Store } from '../src/store/types.js';
import { fakeReader, world } from './support/ep03.js';

const MIN = 60_000;

async function setControl(s: Store, state: 'RUNNING' | 'EMERGENCY_STOP', at: Date) {
  const c = await s.getControl();
  if (!c)
    return s.ensureControl({
      id: 'global',
      state,
      reason: null,
      changedByUserId: null,
      changedAt: at,
      quarantineBefore: null,
      version: 1,
      updatedAt: at,
    });
  return s.updateControl(c.version, { state, changedAt: at, updatedAt: at });
}

async function setup() {
  const w = await world(async () => new MemoryStore());
  const o = await w.as(w.owner);
  const personal = (await o.get('/api/v1/me'))
    .json()
    .workspaces.find((x: { kind: string }) => x.kind === 'PERSONAL').id as string;
  const ownerDest = (
    (await o.get(`/api/v1/workspaces/${personal}/destinations`)).json().items as {
      id: string;
      mine: boolean;
    }[]
  ).find((d) => d.mine)?.id as string;
  assert.ok(ownerDest, 'the owner has a private Sally chat after signing in');
  const now = () => new Date(w.h.clock.t);
  await setControl(w.s, 'EMERGENCY_STOP', now());
  const quota = { limit: 300, used: 0, group: 4 as number | null, fail: false };
  let friend: 'yes' | 'no' | 'down' = 'yes';
  const reader: LineMessagingReader = {
    ...fakeReader(quota),
    getProfileName: async () => {
      if (friend === 'no') throw new LineApiError('unexpected-status', 404, 1);
      if (friend === 'down') throw new LineApiError('network', null, 3);
      return 'not used';
    },
  };
  const input = (over: Partial<Parameters<typeof canaryPreflight>[2]> = {}) => ({
    destinationId: ownerDest,
    session: 'owner-canary-test',
    cap: 1,
    until: new Date(w.h.clock.t + 60 * MIN),
    now: now(),
    ...over,
  });
  return {
    w,
    ownerDest,
    now,
    quota,
    reader,
    input,
    setFriend: (f: typeof friend) => (friend = f),
  };
}

describe('EP05 production canary preflight', () => {
  it("passes only for the active owner's own private chat with every gate green", async () => {
    const t = await setup();
    const r = await canaryPreflight(t.w.s, t.reader, t.input());
    assert.deepEqual(r.problems, []);
    assert.equal(r.ok, true);
    assert.equal(r.destination?.ownersOwnChat, true);
    assert.equal(r.line.friend, 'yes');
    assert.equal(r.line.remaining, 300);
    // Nothing sensitive in the result.
    assert.doesNotMatch(JSON.stringify(r), /U[0-9a-f]{32}|not used/);
  });

  it('refuses a group, a non-owner chat, a missing or inactive destination', async () => {
    const t = await setup();
    const group = await canaryPreflight(t.w.s, t.reader, t.input({ destinationId: t.w.group.id }));
    assert.equal(group.ok, false);
    assert.ok(group.problems.some((p) => /group destinations are never accepted/.test(p)));
    const alice = await canaryPreflight(t.w.s, t.reader, t.input({ destinationId: t.w.mine }));
    assert.equal(alice.ok, false);
    assert.ok(alice.problems.some((p) => /owner's own private chat/.test(p)));
    const missing = await canaryPreflight(
      t.w.s,
      t.reader,
      t.input({ destinationId: '00000000-0000-4000-8000-000000000099' }),
    );
    assert.ok(missing.problems.some((p) => /does not exist/.test(p)));
    await t.w.s.updateDestination(t.ownerDest, { status: 'DISABLED' }, t.now());
    const off = await canaryPreflight(t.w.s, t.reader, t.input());
    assert.ok(off.problems.some((p) => /not ACTIVE/.test(p)));
  });

  it('refuses unless delivery is EMERGENCY_STOP', async () => {
    const t = await setup();
    await setControl(t.w.s, 'RUNNING', t.now());
    const r = await canaryPreflight(t.w.s, t.reader, t.input());
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => /RUNNING, not EMERGENCY_STOP/.test(p)));
  });

  it('refuses without LINE, when the owner is not a friend or blocked Sally, and when quota is short', async () => {
    const t = await setup();
    const none = await canaryPreflight(t.w.s, null, t.input());
    assert.ok(none.problems.some((p) => /no LINE channel token/.test(p)));
    t.setFriend('no');
    const notFriend = await canaryPreflight(t.w.s, t.reader, t.input());
    assert.equal(notFriend.line.friend, 'no');
    assert.equal(notFriend.ok, false);
    t.setFriend('down');
    assert.equal((await canaryPreflight(t.w.s, t.reader, t.input())).line.friend, 'unavailable');
    t.setFriend('yes');
    t.quota.used = 300;
    const short = await canaryPreflight(t.w.s, t.reader, t.input());
    assert.ok(short.problems.some((p) => /quota remaining 0 is below the cap 1/.test(p)));
    t.quota.used = 0;
    t.quota.fail = true;
    const down = await canaryPreflight(t.w.s, t.reader, t.input());
    assert.ok(down.problems.some((p) => /quota check failed/.test(p)));
    t.quota.fail = false;
    const d = await t.w.s.getDestination(t.ownerDest);
    const at = t.now();
    await t.w.s.upsertLineFriend({
      id: '00000000-0000-4000-8000-0000000000f1',
      lineUserId: d!.lineTargetId,
      status: 'BLOCKED',
      firstFollowAt: at,
      lastFollowAt: at,
      lastUnfollowAt: at,
      lastEventAt: at,
      displayName: null,
      profileObservedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    const blocked = await canaryPreflight(t.w.s, t.reader, t.input());
    assert.ok(blocked.problems.some((p) => /blocked Sally/.test(p)));
  });

  it('refuses a session label that was already used and reminders already due in the window', async () => {
    const t = await setup();
    // A reminder due inside the window (another user's appointment) would be consumed.
    await t.w.create(t.w.a); // reminders 26 Nov 18:00, 27 Nov 06:00 and 09:00 Bangkok
    t.w.at('2026-11-26T10:30:00.000Z');
    await t.w.engine('DISABLED').tick(); // materializes (control is EMERGENCY_STOP: nothing claimed)
    const due = await canaryPreflight(t.w.s, t.reader, t.input({ now: t.now() }));
    assert.equal(due.activeDueInWindow, 1);
    assert.ok(due.problems.some((p) => /already due inside the canary window/.test(p)));

    // Spend a session: one live attempt under it (control RUNNING briefly, as in a real canary).
    await setControl(t.w.s, 'RUNNING', t.now());
    t.w.at('2026-11-26T11:00:00.000Z');
    const e = t.w.engine('LIVE_TEST', {
      liveTest: {
        session: 'owner-canary-test',
        cap: 1,
        until: new Date(t.w.h.clock.t + 30 * MIN),
        allowList: new Set([t.w.mine]),
        countEveryAttempt: true,
      },
    });
    await e.refreshQuota();
    await e.tick();
    await setControl(t.w.s, 'EMERGENCY_STOP', t.now());
    const used = await canaryPreflight(t.w.s, t.reader, t.input({ now: t.now() }));
    assert.equal(used.sessionAttempts, 1);
    assert.ok(used.problems.some((p) => /session owner-canary-test was already used/.test(p)));
    const fresh = await canaryPreflight(
      t.w.s,
      t.reader,
      t.input({ session: 'owner-canary-2', now: t.now() }),
    );
    assert.equal(fresh.sessionAttempts, 0);

    // The ledger view: one accepted attempt, to the approved destination only, no LINE ids.
    const st = await canaryStatus(t.w.s, {
      destinationId: t.w.mine,
      session: 'owner-canary-test',
      since: new Date('2026-11-26T00:00:00.000Z'),
      month: '2026-11',
    });
    assert.equal(st.session.attempts, 1);
    assert.equal(st.session.accepted, 1);
    assert.equal(st.session.otherDestinations, 0);
    assert.equal(st.control, 'EMERGENCY_STOP');
    assert.equal(st.quotaMonth?.committedTotal, 1);
    assert.doesNotMatch(JSON.stringify(st), /U[0-9a-f]{32}|retryKey/);
  });
});
