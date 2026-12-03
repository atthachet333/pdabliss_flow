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

  it('production starts DISABLED by default and never accepts unrestricted PRODUCTION', () => {
    assert.equal(parseWorkerConfig(prod, now).mode, 'DISABLED');
    assert.throws(
      () => parseWorkerConfig({ ...prod, FLOW_OUTBOUND_MODE: 'PRODUCTION' }, now),
      WorkerConfigError,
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

  it('refuses PRODUCTION in EP03 and unknown modes', () => {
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
