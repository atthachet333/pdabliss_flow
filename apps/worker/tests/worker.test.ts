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
