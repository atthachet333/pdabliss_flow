import assert from 'node:assert/strict';
import { test } from 'node:test';
import { report } from './flow-monitor-report.mjs';

const t0 = new Date('2026-12-05T03:00:00.000Z');
const later = (min) => new Date(t0.getTime() + min * 60_000);
const ok = (alerts = [], level = 'OK') =>
  JSON.stringify({ ok: true, level, checks: [], alerts, contained: false, resolved: [] });

test('a healthy run writes no alert and clears the failure state', () => {
  const r = report({ state: {}, exitCode: 0, stdout: ok(), now: t0 });
  assert.deepEqual(r.alerts, []);
  assert.equal(r.latest.ran, true);
  assert.equal(r.state.consecutiveFailures, 0);
});

test('new monitor alerts become one log line each', () => {
  const r = report({
    state: {},
    exitCode: 2,
    stdout: ok(
      [{ check: 'backup', level: 'WARNING', detail: 'no encrypted backup found' }],
      'WARNING',
    ),
    now: t0,
  });
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0], /WARNING backup: no encrypted backup found/);
});

test('database unavailable: alert when it starts, deduplicated hourly, recovery recorded', () => {
  let s = {};
  const runs = [];
  for (const min of [0, 5, 10, 55, 65]) {
    const r = report({
      state: s,
      exitCode: 1,
      stdout: 'flow-admin: Database is not configured.',
      now: later(min),
    });
    s = r.state;
    runs.push(r.alerts.length);
  }
  assert.deepEqual(runs, [1, 0, 0, 0, 1], 'first failure, then at most hourly');
  assert.equal(s.consecutiveFailures, 5);
  const back = report({ state: s, exitCode: 0, stdout: ok(), now: later(70) });
  assert.equal(back.alerts.length, 1);
  assert.match(back.alerts[0], /recovered/);
  assert.equal(back.state.failingSince, null);
});

test('a crashed or garbled monitor process counts as a failed run', () => {
  const r = report({ state: {}, exitCode: 0, stdout: '{not json', now: t0 });
  assert.equal(r.latest.ran, false);
  assert.equal(r.latest.level, 'CRITICAL');
  assert.equal(r.alerts.length, 1);
});
