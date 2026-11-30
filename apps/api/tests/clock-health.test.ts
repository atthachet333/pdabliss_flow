import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLOCK_REFERENCE_MAX_AGE_MS, DispatchClock } from '../src/notifications/clock-health.js';

function clock(instant = Date.parse('2028-03-01T00:00:00Z')) {
  let wall = instant;
  let mono = 0;
  const guard = new DispatchClock(
    () => wall,
    () => mono,
  );
  const step = (ms: number, elapsed = ms) => {
    wall += ms;
    mono += elapsed;
  };
  const refresh = (
    offset = 0,
    opts: { elapsed?: number; age?: string; secondOffset?: number; single?: boolean } = {},
  ) => {
    guard.beginRefresh();
    for (const [i, endpoint] of ['quota', 'consumption'].entries()) {
      if (i === 1 && opts.single) break;
      const start = guard.capture();
      const date = new Date(
        wall + (i === 1 ? (opts.secondOffset ?? offset) : offset),
      ).toUTCString();
      step(opts.elapsed ?? 80);
      guard.observe(endpoint, date, opts.age ?? null, start, guard.capture());
    }
    return guard.completeRefresh(true);
  };
  return { guard, refresh, step, now: () => wall };
}

describe('dispatch clock reference', () => {
  it('starts closed and bounds UTC with room for network latency and whole-second resolution', () => {
    const c = clock();
    assert.equal(c.guard.health().status, 'unavailable');
    const result = c.refresh();
    assert.equal(result.status, 'healthy');
    assert.ok(
      result.bounds && +result.bounds.earliest < c.now() && +result.bounds.latest > c.now(),
    );
    c.step(CLOCK_REFERENCE_MAX_AGE_MS - 1);
    assert.equal(c.guard.health().status, 'healthy');
    c.step(1);
    assert.equal(c.guard.health().status, 'stale');
    assert.equal(c.guard.health().bounds, null);
  });

  it('rejects fast and slow clocks, forward and backward steps, and conflicting witnesses', () => {
    for (const offset of [-30_100, 30_100]) {
      assert.equal(clock().refresh(offset).status, 'degraded');
      const c = clock();
      c.refresh();
      c.step(offset, 1);
      assert.equal(c.guard.health().bounds, null);
      assert.equal(c.guard.health().status, 'degraded');
    }
    assert.equal(clock().refresh(0, { secondOffset: 10_000 }).status, 'degraded');
  });

  it('rejects aged, slow, incomplete and unsuccessful rounds', () => {
    for (const bad of [{ age: '5' }, { elapsed: 1001 }, { single: true }]) {
      assert.equal(clock().refresh(0, bad).status, 'unavailable');
    }
    const c = clock();
    c.refresh();
    c.guard.beginRefresh();
    assert.equal(c.guard.completeRefresh(false).bounds, null);
  });
});
