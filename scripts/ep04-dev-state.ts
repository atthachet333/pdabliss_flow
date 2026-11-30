/** Read-only verification of the development dispatch boundary. */
import assert from 'node:assert/strict';
import { DB_NAMES } from '../apps/api/src/db/guard.js';
import { workerState } from '../apps/api/src/domain/notifications.js';
import { createPrismaClient, PrismaStore } from '../apps/api/src/store/prisma.js';
import { loadWorkerEnv } from '../apps/api/src/worker-runtime.js';

const env = loadWorkerEnv();
assert.equal((env.FLOW_OUTBOUND_MODE ?? 'DISABLED').trim().toUpperCase(), 'DISABLED');
const store = new PrismaStore(createPrismaClient(env.DATABASE_URL, 'dev-runtime'));
try {
  await store.verifyConnection(DB_NAMES.dev);
  const now = new Date();
  assert.equal((await store.getControl())?.state, 'EMERGENCY_STOP');
  const beats = await store.listHeartbeats({ since: new Date(+now - 15 * 60_000), limit: 10 });
  assert.equal(workerState(beats, now).status, 'not-running');
  console.log(
    'Development control EMERGENCY_STOP, outbound DISABLED, no current worker heartbeat.',
  );
} finally {
  await store.close();
}
