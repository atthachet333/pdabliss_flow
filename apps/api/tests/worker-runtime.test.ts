import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { it } from 'node:test';
import { createWorkerRuntime } from '../src/worker-runtime.js';

it('refuses real transport for a test database before opening a connection', async () => {
  const settings = {
    mode: 'LIVE_TEST' as const,
    pollMs: 2000,
    batchSize: 1,
    assetBaseUrl: null,
    liveTest: {
      session: 'synthetic',
      cap: 1,
      until: new Date('2028-03-01T00:00:00Z'),
      allowList: new Set(['fixture']),
    },
  };
  await assert.rejects(
    createWorkerRuntime(
      {
        DATABASE_URL: 'not-a-real-url',
        NODE_ENV: 'test',
        FLOW_DB_PURPOSE: 'test',
        LINE_CHANNEL_ACCESS_TOKEN: randomBytes(32).toString('hex'),
      },
      settings,
      { info() {}, warn() {} },
    ),
    /transport is disabled for test database environments/,
  );
});

it('EP05 PRODUCTION: refused without a token or policy, and for test databases, before connecting', async () => {
  const production = {
    label: 'internal-beta',
    until: new Date('2028-03-01T00:00:00Z'),
    monthlyBudget: 150,
    safetyReserve: 30,
    hourlyLimit: 20,
    dailyLimit: 60,
  };
  const base = { mode: 'PRODUCTION' as const, pollMs: 2000, batchSize: 1, assetBaseUrl: null };
  const log = { info() {}, warn() {} };
  await assert.rejects(
    createWorkerRuntime(
      { DATABASE_URL: 'not-a-real-url' },
      { ...base, liveTest: null, production },
      log,
    ),
    /PRODUCTION requires a LINE channel token and an approved production policy/,
  );
  await assert.rejects(
    createWorkerRuntime(
      {
        DATABASE_URL: 'not-a-real-url',
        LINE_CHANNEL_ACCESS_TOKEN: randomBytes(32).toString('hex'),
      },
      { ...base, liveTest: null, production: null },
      log,
    ),
    /approved production policy/,
  );
  await assert.rejects(
    createWorkerRuntime(
      {
        DATABASE_URL: 'not-a-real-url',
        NODE_ENV: 'test',
        FLOW_DB_PURPOSE: 'test',
        LINE_CHANNEL_ACCESS_TOKEN: randomBytes(32).toString('hex'),
      },
      { ...base, liveTest: null, production },
      log,
    ),
    /PRODUCTION transport is disabled for test database environments/,
  );
});
