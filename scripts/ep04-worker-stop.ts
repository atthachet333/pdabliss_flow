/** Exercise connection recovery and Windows IPC shutdown with outbound disabled. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { createConnection, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { openTestStore, testUrl } from '../apps/api/tests-db/support/db.js';
import { assertDatabaseTarget } from '../apps/api/src/db/guard.js';

const url = testUrl();
assert.ok(url, 'FLOW test database is required');
const target = assertDatabaseTarget(url, 'test');
const store = await openTestStore();
const temp = await mkdtemp(join(tmpdir(), 'flow-worker-stop-'));
let disconnected = false;
const sockets = new Set<Socket>();
const proxy = createServer((client) => {
  if (disconnected) {
    client.destroy();
    return;
  }
  const host = target.host === 'localhost' ? '127.0.0.1' : target.host.replace(/^\[|\]$/g, '');
  const upstream = createConnection({ host, port: target.port });
  for (const socket of [client, upstream]) {
    sockets.add(socket);
    socket.on('error', () => {
      client.destroy();
      upstream.destroy();
    });
    socket.once('close', () => {
      sockets.delete(socket);
      client.destroy();
      upstream.destroy();
    });
  }
  client.pipe(upstream).pipe(client);
});
proxy.listen(0, '127.0.0.1');
await once(proxy, 'listening');
const viaProxy = new URL(url);
viaProxy.hostname = '127.0.0.1';
viaProxy.port = String((proxy.address() as AddressInfo).port);
const child = fork('apps/worker/dist/index.js', [], {
  execArgv: [],
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  env: {
    SystemRoot: process.env.SystemRoot,
    PATH: process.env.PATH,
    TEMP: temp,
    FLOW_ENV_FILE: join(temp, 'absent.env'),
    FLOW_SECRET_DIR: temp,
    NODE_ENV: 'test',
    FLOW_DB_PURPOSE: 'test',
    DATABASE_URL: viaProxy.href,
    FLOW_OUTBOUND_MODE: 'DISABLED',
    FLOW_WORKER_POLL_MS: '2000',
  },
});
const exited = once(child, 'exit');
child.stdout?.resume();
assert.ok(child.stderr);
let failedTick = false;
const stderr = createInterface({ input: child.stderr });
stderr.on('line', (line) => {
  try {
    if (JSON.parse(line).msg === 'tick failed') failedTick = true;
  } catch {
    /* sanitized diagnostic */
  }
});
const started = new Date();
const find = async () =>
  (await store.listHeartbeats({ since: new Date(+started - 5000), limit: 20 })).find((beat) =>
    beat.workerId.includes(`-${child.pid}-`),
  );
async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  message: string,
  milliseconds: number,
) {
  const deadline = performance.now() + milliseconds;
  for (;;) {
    if (await predicate()) return;
    assert.ok(child.exitCode === null && performance.now() < deadline, message);
    await delay(150);
  }
}
try {
  await waitFor(
    async () => ((await find())?.ticks ?? 0) >= 1,
    'No heartbeat from the controlled worker',
    12000,
  );
  const initialTicks = (await find())?.ticks ?? 0;
  const cutAt = performance.now();
  disconnected = true;
  for (const socket of sockets) socket.destroy();
  await waitFor(() => failedTick, 'Worker did not report the controlled connection loss', 25000);
  disconnected = false;
  await waitFor(
    async () => {
      const beat = await find();
      return !!beat && beat.ticks >= initialTicks + 2 && beat.lastErrorClass === null;
    },
    'Worker did not recover after the proxy reopened',
    25000,
  );
  console.log(
    `Worker survived connection loss and resumed healthy ticks in ${Math.round(performance.now() - cutAt)} ms.`,
  );
  assert.ok(child.connected);
  const stopStarted = performance.now();
  child.send('shutdown');
  const timer = setTimeout(() => child.kill(), 8500);
  try {
    const [code, signal] = await exited;
    assert.equal(code, 0);
    assert.equal(signal, null);
    assert.ok((await find())?.stoppedAt, 'Worker must persist its stopped heartbeat');
    console.log(
      `Worker IPC shutdown and stopped heartbeat verified in ${Math.round(performance.now() - stopStarted)} ms.`,
    );
  } finally {
    clearTimeout(timer);
  }
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill();
    await exited;
  }
  await store.close();
  stderr.close();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => proxy.close(() => resolve()));
  await rmdir(temp);
}
