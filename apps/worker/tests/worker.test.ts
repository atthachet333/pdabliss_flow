import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseWorkerConfig, WorkerConfigError } from '../src/config.js';

const now = new Date('2026-11-29T12:00:00Z');
const dest = '6a1f3c2e-1111-4222-8333-444455556666';
const live = {
  FLOW_OUTBOUND_MODE: 'LIVE_TEST',
  FLOW_LIVE_TEST_APPROVED: 'owner-approved',
  FLOW_LIVE_TEST_SESSION: 'ep03-acceptance-1',
  FLOW_LIVE_TEST_DESTINATIONS: dest,
  FLOW_LIVE_TEST_UNTIL: '2026-11-29T14:00:00Z',
};

describe('EP05 deployment activation policy', () => {
  const prod = { FLOW_DEPLOYMENT: 'production' };
  const canary = {
    ...prod,
    FLOW_OUTBOUND_MODE: 'LIVE_TEST',
    FLOW_LIVE_TEST_SESSION: 'ep05-canary-1',
    FLOW_LIVE_TEST_APPROVED: 'owner-approved:production:ep05-canary-1',
    FLOW_LIVE_TEST_DESTINATIONS: dest,
    FLOW_LIVE_TEST_UNTIL: '2026-11-29T13:00:00Z',
  };

  it('production starts DISABLED by default and never accepts unapproved PRODUCTION', () => {
    assert.equal(parseWorkerConfig(prod, now).mode, 'DISABLED');
    assert.throws(
      () => parseWorkerConfig({ ...prod, FLOW_OUTBOUND_MODE: 'PRODUCTION' }, now),
      WorkerConfigError,
    );
  });

  const production = {
    ...prod,
    FLOW_OUTBOUND_MODE: 'PRODUCTION',
    FLOW_PRODUCTION_LABEL: 'internal-beta-1',
    FLOW_PRODUCTION_APPROVED: 'owner-approved:production:internal-beta-1',
    FLOW_PRODUCTION_UNTIL: '2026-12-20T00:00:00Z',
  };
  const problems = (env: Record<string, string>) => {
    try {
      parseWorkerConfig(env, now);
      return [];
    } catch (e) {
      return (e as WorkerConfigError).problems;
    }
  };

  it('EP05 PRODUCTION: target- and label-bound approval, expiry, conservative defaults', () => {
    const c = parseWorkerConfig(production, now);
    assert.equal(c.mode, 'PRODUCTION');
    assert.deepEqual(
      { ...c.production, until: c.production?.until.toISOString() },
      {
        label: 'internal-beta-1',
        until: '2026-12-20T00:00:00.000Z',
        monthlyBudget: 150,
        safetyReserve: 30,
        hourlyLimit: 20,
        dailyLimit: 60,
      },
    );
    assert.equal(c.liveTest, null);
  });

  it('EP05 PRODUCTION refusals: wrong target, approval, label, expiry, limits', () => {
    const p = (o: Record<string, string>) => problems({ ...production, ...o }).join(' | ');
    assert.match(
      p({ FLOW_DEPLOYMENT: 'rehearsal' }),
      /only allowed with FLOW_DEPLOYMENT=production/,
    );
    assert.match(
      problems({ ...production, FLOW_DEPLOYMENT: '' }).join(' | '),
      /only allowed with FLOW_DEPLOYMENT=production/,
    );
    assert.match(p({ FLOW_PRODUCTION_APPROVED: 'owner-approved' }), /owner approval/);
    assert.match(
      p({ FLOW_PRODUCTION_APPROVED: 'owner-approved:rehearsal:internal-beta-1' }),
      /owner approval/,
    );
    assert.match(p({ FLOW_PRODUCTION_LABEL: 'Beta!' }), /FLOW_PRODUCTION_LABEL/);
    assert.match(p({ FLOW_PRODUCTION_UNTIL: '2026-11-29T11:00:00Z' }), /expired/);
    assert.match(p({ FLOW_PRODUCTION_UNTIL: '2027-06-01T00:00:00Z' }), /at most 120 days/);
    assert.match(p({ FLOW_PRODUCTION_UNTIL: '' }), /required ISO instant/);
    assert.match(p({ FLOW_PRODUCTION_MONTHLY_BUDGET: '301' }), /between 1 and 300/);
    assert.match(
      p({ FLOW_PRODUCTION_MONTHLY_BUDGET: '280', FLOW_PRODUCTION_SAFETY_RESERVE: '30' }),
      /fit the 300-message free plan/,
    );
    assert.match(
      p({ FLOW_PRODUCTION_HOURLY_LIMIT: '50', FLOW_PRODUCTION_DAILY_LIMIT: '40' }),
      /must not exceed the daily limit/,
    );
    assert.match(
      p({ FLOW_PRODUCTION_DAILY_LIMIT: '100', FLOW_PRODUCTION_MONTHLY_BUDGET: '50' }),
      /must not exceed the monthly budget/,
    );
  });

  it('DRY_RUN is refused on production (allowed on the rehearsal target)', () => {
    assert.throws(
      () => parseWorkerConfig({ ...prod, FLOW_OUTBOUND_MODE: 'DRY_RUN' }, now),
      WorkerConfigError,
    );
    assert.equal(
      parseWorkerConfig({ FLOW_DEPLOYMENT: 'rehearsal', FLOW_OUTBOUND_MODE: 'DRY_RUN' }, now).mode,
      'DRY_RUN',
    );
    assert.throws(() => parseWorkerConfig({ FLOW_DEPLOYMENT: 'staging' }, now), WorkerConfigError);
  });

  it('a bounded canary needs its own target- and session-bound approval; cap defaults to 1', () => {
    const c = parseWorkerConfig(canary, now);
    assert.equal(c.mode, 'LIVE_TEST');
    assert.equal(c.liveTest?.cap, 1);
    assert.equal(c.liveTest?.countEveryAttempt, true, 'a deployment canary counts every attempt');
    const refused: Record<string, string>[] = [
      { FLOW_LIVE_TEST_APPROVED: 'owner-approved' }, // development approval does not carry over
      { FLOW_LIVE_TEST_APPROVED: 'owner-approved:rehearsal:ep05-canary-1' },
      { FLOW_LIVE_TEST_APPROVED: 'owner-approved:production:other-session' },
      { FLOW_LIVE_TEST_CAP: '4' },
      {
        FLOW_LIVE_TEST_DESTINATIONS: [
          dest,
          dest.replace('6666', '7777'),
          dest.replace('6666', '8888'),
        ].join(','),
      },
      { FLOW_LIVE_TEST_UNTIL: '2026-11-29T14:30:00Z' }, // 2.5 h window
      { FLOW_LIVE_TEST_UNTIL: '2026-11-29T11:59:00Z' }, // already over
    ];
    for (const r of refused)
      assert.throws(
        () => parseWorkerConfig({ ...canary, ...r }, now),
        WorkerConfigError,
        JSON.stringify(r),
      );
  });
});

describe('worker configuration (fail closed)', () => {
  it('defaults to DISABLED — nothing is ever sent without explicit configuration', () => {
    const c = parseWorkerConfig({}, now);
    assert.equal(c.mode, 'DISABLED');
    assert.equal(c.liveTest, null);
    assert.equal(c.pollMs, 15_000);
  });

  it('accepts DRY_RUN without any live-test settings', () => {
    assert.equal(parseWorkerConfig({ FLOW_OUTBOUND_MODE: 'dry_run' }, now).mode, 'DRY_RUN');
  });

  it('refuses PRODUCTION outside the production deployment, and unknown modes', () => {
    assert.throws(
      () => parseWorkerConfig({ FLOW_OUTBOUND_MODE: 'PRODUCTION' }, now),
      WorkerConfigError,
    );
    assert.throws(
      () => parseWorkerConfig({ FLOW_OUTBOUND_MODE: 'SEND_ALL' }, now),
      WorkerConfigError,
    );
  });

  it('LIVE_TEST needs owner approval, allow-list, session and a bounded window; cap defaults to 5', () => {
    const c = parseWorkerConfig(live, now);
    assert.equal(c.liveTest?.cap, 5);
    assert.ok(c.liveTest?.allowList.has(dest));
    assert.equal(c.liveTest?.countEveryAttempt, undefined);
    for (const k of Object.keys(live).filter((k) => k !== 'FLOW_OUTBOUND_MODE')) {
      const env: Record<string, string> = { ...live };
      delete env[k];
      assert.throws(() => parseWorkerConfig(env, now), WorkerConfigError, `missing ${k}`);
    }
    assert.throws(
      () => parseWorkerConfig({ ...live, FLOW_LIVE_TEST_CAP: '21' }, now),
      WorkerConfigError,
    );
    assert.throws(
      () => parseWorkerConfig({ ...live, FLOW_LIVE_TEST_UNTIL: '2026-11-30T12:00:01Z' }, now),
      WorkerConfigError,
      'window longer than 12 h',
    );
    assert.throws(
      () => parseWorkerConfig({ ...live, FLOW_LIVE_TEST_DESTINATIONS: 'Uabc' }, now),
      WorkerConfigError,
      'LINE ids are not accepted in the allow-list',
    );
  });

  it('rejects a non-https asset origin and out-of-range intervals', () => {
    assert.throws(
      () => parseWorkerConfig({ FLOW_FLEX_ASSET_BASE_URL: 'http://example.test' }, now),
      WorkerConfigError,
    );
    assert.throws(() => parseWorkerConfig({ FLOW_WORKER_POLL_MS: '100' }, now), WorkerConfigError);
  });
});
