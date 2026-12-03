/** EP05 internal beta: the read-only production preflight gates (no LINE request is real). */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { productionPreflight } from '../src/deployment/production.js';
import { defaultControl } from '../src/notifications/engine.js';
import { MemoryStore } from '../src/store/memory.js';
import { fakeReader } from './support/ep03.js';

const now = new Date('2026-12-04T03:00:00Z');
const input = { now, monthlyBudget: 150, safetyReserve: 30 };

it('passes only with EMERGENCY_STOP, readable quota above the reserve and nothing in flight', async () => {
  const s = new MemoryStore();
  await s.ensureControl({ ...defaultControl(now), state: 'EMERGENCY_STOP' });
  const ok = await productionPreflight(s, fakeReader({ limit: 300, used: 1 }), input);
  assert.equal(ok.ok, true, ok.problems.join('; '));
  assert.deepEqual(ok.line, { quotaType: 'limited', limit: 300, used: 1 });
  assert.equal(ok.forecast.privateMessages, 0);
  assert.ok(!JSON.stringify(ok).match(/U[0-9a-f]{32}/), 'no LINE ids in the output');

  const low = await productionPreflight(s, fakeReader({ limit: 300, used: 280 }), input);
  assert.match(low.problems.join(' '), /does not exceed the safety reserve/);
  const down = await productionPreflight(s, fakeReader({ limit: 300, used: 0, fail: true }), input);
  assert.match(down.problems.join(' '), /could not be read/);
  const none = await productionPreflight(s, null, input);
  assert.match(none.problems.join(' '), /no LINE channel token/);
  const big = await productionPreflight(s, fakeReader({ limit: 300, used: 0 }), {
    ...input,
    monthlyBudget: 290,
  });
  assert.match(big.problems.join(' '), /exceed the 300-message free plan/);
});

it('refuses while delivery is RUNNING', async () => {
  const s = new MemoryStore();
  await s.ensureControl(defaultControl(now));
  const r = await productionPreflight(s, fakeReader({ limit: 300, used: 0 }), input);
  assert.equal(r.ok, false);
  assert.match(r.problems.join(' '), /must be EMERGENCY_STOP/);
});

it('production-status reports counts, the LINE/ledger discrepancy and breaker trips only', async () => {
  const { productionStatus } = await import('../src/deployment/production.js');
  const s = new MemoryStore();
  await s.ensureControl({ ...defaultControl(now), state: 'EMERGENCY_STOP' });
  const r = await productionStatus(s, fakeReader({ limit: 300, used: 3 }), {
    now,
    label: 'internal-beta-1',
    month: '2026-12',
    since: new Date(now.getTime() - 86_400_000),
  });
  assert.equal(r.session, 'internal-beta-1-2026-12');
  assert.equal(r.sessionCost, 0);
  assert.deepEqual(r.line, { limit: 300, used: 3 });
  assert.equal(r.discrepancy, null, 'no ledger yet: no false discrepancy');
  assert.equal(r.circuitBreakerTripsSince, 0);
  assert.equal(r.control?.state, 'EMERGENCY_STOP');
});
