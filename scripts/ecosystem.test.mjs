// EP05 stage 4: the PM2 definition gives the worker LIVE_TEST only for a complete, target- and
// session-bound canary launch; otherwise it is DISABLED (or not startable at all). Each case loads
// deploy/ecosystem.config.cjs in a fresh child process against a temporary release layout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'flow-eco-'));
const release = join(root, 'releases', '20261203-000000-flow-test');
const profile = join(root, 'profile');
mkdirSync(join(release, 'deploy'), { recursive: true });
copyFileSync(
  resolve(here, '..', 'deploy', 'ecosystem.config.cjs'),
  join(release, 'deploy', 'ecosystem.config.cjs'),
);
writeFileSync(join(release, 'release-manifest.json'), '{}');
for (const t of ['production', 'rehearsal']) {
  mkdirSync(join(profile, '.pdabliss', 'flow', t), { recursive: true });
  writeFileSync(join(profile, '.pdabliss', 'flow', t, `${t}.env`), 'API_PORT=6768\n');
}
after(() => rmSync(root, { recursive: true, force: true }));

const DEST = 'b924c380-0000-4000-8000-00000000541f';
const canary = (session = 'owner-canary-1', target = 'production') => ({
  FLOW_PM2_START_WORKER: 'LIVE_TEST',
  FLOW_LIVE_TEST_APPROVED: `owner-approved:${target}:${session}`,
  FLOW_LIVE_TEST_SESSION: session,
  FLOW_LIVE_TEST_DESTINATIONS: DEST,
  FLOW_LIVE_TEST_CAP: '1',
  FLOW_LIVE_TEST_UNTIL: '2026-12-03T10:00:00.000Z',
});

function load(extra, target = 'production') {
  const env = {
    SystemRoot: process.env.SystemRoot ?? '',
    PATH: process.env.PATH ?? '',
    USERPROFILE: profile,
    FLOW_PM2_TARGET: target,
    ...extra,
  };
  const code = `process.stdout.write(JSON.stringify(require(${JSON.stringify(join(release, 'deploy', 'ecosystem.config.cjs'))})))`;
  try {
    const out = execFileSync(process.execPath, ['-e', code], { env, stdio: 'pipe' }).toString();
    return { ok: true, apps: Object.fromEntries(JSON.parse(out).apps.map((a) => [a.name, a])) };
  } catch (e) {
    return { ok: false, error: String(e.stderr ?? e.message) };
  }
}

describe('EP05 PM2 definition: worker launch modes', () => {
  it('a plain start never starts the worker; worker-start is DISABLED with auto-restart', () => {
    const plain = load({});
    assert.equal(plain.apps['flow-worker'].autostart, false);
    assert.equal(plain.apps['flow-worker'].env.FLOW_OUTBOUND_MODE, 'DISABLED');
    const disabled = load({ FLOW_PM2_START_WORKER: 'DISABLED' });
    const w = disabled.apps['flow-worker'];
    assert.equal(w.autostart, true);
    assert.equal(w.autorestart, true);
    assert.equal(w.env.FLOW_OUTBOUND_MODE, 'DISABLED');
    assert.equal(w.env.FLOW_LIVE_TEST_SESSION, undefined);
    // Canary values present in the launch environment are ignored unless the launch is LIVE_TEST.
    const ignored = load({ ...canary(), FLOW_PM2_START_WORKER: 'DISABLED' });
    assert.equal(ignored.apps['flow-worker'].env.FLOW_OUTBOUND_MODE, 'DISABLED');
    assert.equal(ignored.apps['flow-worker'].env.FLOW_LIVE_TEST_APPROVED, undefined);
    // A PRODUCTION launch without the complete approval throws: nothing starts.
    assert.equal(load({ FLOW_PM2_START_WORKER: 'PRODUCTION' }).ok, false);
  });

  it('an approved canary launch gives the worker exactly the five values, no auto-restart', () => {
    const r = load(canary());
    assert.ok(r.ok, r.error);
    const w = r.apps['flow-worker'];
    assert.equal(w.autostart, true);
    assert.equal(w.autorestart, false);
    assert.equal(w.env.FLOW_OUTBOUND_MODE, 'LIVE_TEST');
    assert.equal(w.env.FLOW_LIVE_TEST_DESTINATIONS, DEST);
    assert.equal(w.env.FLOW_LIVE_TEST_CAP, '1');
    // API and gateway never receive LIVE_TEST settings from the definition.
    for (const n of ['flow-api', 'flow-gateway']) {
      assert.equal(r.apps[n].env.FLOW_OUTBOUND_MODE, undefined);
      assert.equal(r.apps[n].env.FLOW_LIVE_TEST_APPROVED, undefined);
    }
  });

  it('refuses an incomplete or mismatched approval (the definition throws: nothing starts)', () => {
    const cases = [
      { ...canary(), FLOW_LIVE_TEST_APPROVED: 'owner-approved' },
      { ...canary(), FLOW_LIVE_TEST_APPROVED: 'owner-approved:rehearsal:owner-canary-1' },
      { ...canary(), FLOW_LIVE_TEST_APPROVED: 'owner-approved:production:other' },
      { ...canary(), FLOW_LIVE_TEST_SESSION: 'Bad Session' },
      { ...canary(), FLOW_LIVE_TEST_DESTINATIONS: '' },
      { ...canary(), FLOW_LIVE_TEST_UNTIL: '' },
      { ...canary(), FLOW_LIVE_TEST_CAP: '' },
    ];
    for (const c of cases) {
      const r = load(c);
      assert.equal(r.ok, false, JSON.stringify(c));
      assert.match(r.error, /complete target- and session-bound approval/);
    }
    // The approval names the target: a production approval does not launch on rehearsal.
    assert.equal(load(canary(), 'rehearsal').ok, false);
    const reh = load(canary('owner-canary-1', 'rehearsal'), 'rehearsal');
    assert.equal(reh.apps['flow-reh-worker'].env.FLOW_OUTBOUND_MODE, 'LIVE_TEST');
  });
});

const production = (label = 'internal-beta-1') => ({
  FLOW_PM2_START_WORKER: 'PRODUCTION',
  FLOW_PRODUCTION_APPROVED: `owner-approved:production:${label}`,
  FLOW_PRODUCTION_LABEL: label,
  FLOW_PRODUCTION_UNTIL: '2026-12-20T00:00:00.000Z',
  FLOW_PRODUCTION_MONTHLY_BUDGET: '100',
  FLOW_PRODUCTION_SAFETY_RESERVE: '30',
  FLOW_PRODUCTION_HOURLY_LIMIT: '15',
  FLOW_PRODUCTION_DAILY_LIMIT: '40',
});

describe('EP05 PM2 definition: PRODUCTION launch (internal beta)', () => {
  it('an approved PRODUCTION launch gives the worker the seven values and auto-restart with back-off', () => {
    const r = load(production());
    assert.ok(r.ok, r.error);
    const w = r.apps['flow-worker'];
    assert.equal(w.autostart, true);
    assert.equal(w.autorestart, true);
    assert.equal(w.exp_backoff_restart_delay, 5000);
    assert.equal(w.env.FLOW_OUTBOUND_MODE, 'PRODUCTION');
    assert.equal(w.env.FLOW_PRODUCTION_MONTHLY_BUDGET, '100');
    assert.equal(w.env.FLOW_LIVE_TEST_APPROVED, undefined);
    for (const n of ['flow-api', 'flow-gateway']) {
      assert.equal(r.apps[n].env.FLOW_OUTBOUND_MODE, undefined);
      assert.equal(r.apps[n].env.FLOW_PRODUCTION_APPROVED, undefined);
    }
    // Production values in the shell are ignored unless the launch is PRODUCTION.
    const d = load({ ...production(), FLOW_PM2_START_WORKER: 'DISABLED' });
    assert.equal(d.apps['flow-worker'].env.FLOW_OUTBOUND_MODE, 'DISABLED');
    assert.equal(d.apps['flow-worker'].env.FLOW_PRODUCTION_APPROVED, undefined);
  });

  it('refuses an incomplete or mismatched approval, and any non-production target', () => {
    const cases = [
      { ...production(), FLOW_PRODUCTION_APPROVED: 'owner-approved' },
      { ...production(), FLOW_PRODUCTION_APPROVED: 'owner-approved:rehearsal:internal-beta-1' },
      { ...production(), FLOW_PRODUCTION_LABEL: 'Bad Label' },
      { ...production(), FLOW_PRODUCTION_UNTIL: '' },
      { ...production(), FLOW_PRODUCTION_DAILY_LIMIT: '' },
    ];
    for (const c of cases) {
      const r = load(c);
      assert.equal(r.ok, false, JSON.stringify(c));
      assert.match(r.error, /complete production-bound owner approval/);
    }
    assert.equal(load(production(), 'rehearsal').ok, false, 'never on rehearsal');
  });
});
