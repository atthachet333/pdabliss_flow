import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createLinePushClient } from '../../src/line/outbound.js';
import { DEFAULT_ENGINE_CONFIG, NotificationEngine } from '../../src/notifications/engine.js';
import { fakeReader } from '../../tests/support/ep03.js';
import { openTestStore } from './db.js';

const [endpoint, instant, destinationId, stage] = process.argv.slice(2);
assert.ok(process.send && endpoint && instant && destinationId);
const url = new URL(endpoint);
assert.equal(url.protocol, 'http:');
assert.equal(url.hostname, '127.0.0.1');
assert.ok(url.port);
assert.equal(url.origin, endpoint);
const now = new Date(instant);
assert.ok(Number.isFinite(+now));
const store = await openTestStore();
try {
  const client = createLinePushClient({
    baseUrl: url.origin,
    accessToken: 'local-provider-fixture',
    timeoutMs: 25_000,
  });
  const e = new NotificationEngine(
    {
      clock: () => now,
      store,
      reader: fakeReader({ limit: 10, used: 0 }),
      pusher: {
        async push(request) {
          const result = await client.push(request);
          if (stage === 'after-response' && result.kind === 'accepted') {
            process.send?.('response-received');
            await delay(30_000);
          }
          return result;
        },
      },
    },
    {
      ...DEFAULT_ENGINE_CONFIG,
      workerId: randomUUID(),
      mode: 'LIVE_TEST',
      liveTest: {
        allowList: new Set([destinationId]),
        cap: 10,
        session: 'process-recovery',
        until: new Date(+now + 3_600_000),
      },
    },
  );
  assert.equal(await e.refreshQuota(), 'ok');
  await e.tick();
} finally {
  await store.close();
}
process.disconnect?.();
