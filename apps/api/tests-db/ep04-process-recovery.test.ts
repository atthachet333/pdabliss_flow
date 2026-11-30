import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { world } from '../tests/support/ep03.js';
import { testStore } from './support/db.js';

const initial = '2026-11-26T11:00:00.000Z';
const task = fileURLToPath(new URL('./support/ep04-worker-child.ts', import.meta.url));

for (const scenario of [
  'before-acceptance',
  'response-in-transit',
  'after-response',
  'repeated-interruption',
  'after-expiry',
  'after-retry-key-expiry',
  'after-revocation',
] as const) {
  it(`EP04 R2 native process interruption: ${scenario}`, { timeout: 35_000 }, async (t) => {
    const w = await world(testStore);
    t.after(() => w.h.close());
    const a = await w.create(w.a, {
      reminders: [{ kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true }],
    });
    let received: () => void = () => undefined;
    let stage =
      scenario === 'before-acceptance'
        ? 'before-acceptance'
        : scenario === 'after-response'
          ? 'complete'
          : 'response-in-transit';
    const requests: string[] = [];
    const accepted = new Set<string>();
    const provider = createServer(async (request, response) => {
      for await (const _chunk of request) {
        /* wait for the entire request */
      }
      const key = request.headers['x-line-retry-key'];
      if (typeof key !== 'string' || request.url !== '/v2/bot/message/push') {
        response.writeHead(400).end();
        return;
      }
      requests.push(key);
      const duplicate = accepted.has(key);
      if (stage !== 'before-acceptance') accepted.add(key);
      if (stage === 'complete') {
        response
          .writeHead(
            duplicate ? 409 : 200,
            duplicate
              ? { 'x-line-accepted-request-id': 'fake-acceptance' }
              : { 'x-line-request-id': 'fake-acceptance' },
          )
          .end();
      }
      if (stage === 'response-in-transit') {
        // Send an incomplete HTTP header over the socket before killing the worker.
        response.socket?.write('HTTP/1.1 200 OK\r\nX-Line-Request', received);
        return;
      }
      received();
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const port = (provider.address() as AddressInfo).port;
    const children = new Set<ChildProcess>();
    t.after(async () => {
      const exits = [...children].map(async (child) => {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      });
      provider.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => provider.close(() => resolve())),
        ...exits,
      ]);
    });
    const start = (time: Date, awaitResponse = false) => {
      const child = fork(
        task,
        [
          `http://127.0.0.1:${port}`,
          time.toISOString(),
          w.mine,
          awaitResponse ? 'after-response' : 'normal',
        ],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
      );
      children.add(child);
      const exit = once(child, 'exit').then(([code, signal]) => {
        children.delete(child);
        return { code, signal };
      });
      return { child, exit };
    };
    const interrupt = async (time: Date, afterResponse = false) => {
      const request = new Promise<void>((resolve) => {
        received = resolve;
      });
      const worker = start(time, afterResponse);
      const reached = afterResponse
        ? once(worker.child, 'message').then(([message]) =>
            assert.equal(message, 'response-received'),
          )
        : request;
      await Promise.race([
        reached,
        worker.exit.then((result) => assert.fail(JSON.stringify(result))),
      ]);
      const [sending] = await w.deliveries(a.id);
      assert.equal(sending?.status, 'SENDING');
      assert.ok(worker.child.kill(), 'terminate only the child created by this test');
      const result = await worker.exit;
      assert.ok(result.signal || result.code !== 0);
    };
    const at = new Date(initial);
    await interrupt(at, scenario === 'after-response');
    assert.equal(accepted.size, scenario === 'before-acceptance' ? 0 : 1);
    if (scenario === 'repeated-interruption') {
      await interrupt(new Date(+at + 61_000));
      assert.equal((await w.s.getQuotaMonth('2026-11'))?.committedTotal, 1);
    }
    if (scenario === 'after-retry-key-expiry') {
      const [row] = await w.deliveries(a.id);
      assert.ok(row);
      await w.s.updateDelivery(
        row.id,
        { statuses: ['SENDING'] },
        {
          expiresAt: new Date(+at + 48 * 3_600_000),
        },
      );
    }
    if (scenario === 'after-revocation') {
      w.at(initial);
      const owner = await w.as(w.owner);
      const revoked = await owner.post(`/api/v1/admin/users/${w.alice.id}/status`, {
        action: 'revoke',
      });
      assert.equal(revoked.statusCode, 200, revoked.body);
    }
    stage = 'complete';
    const elapsed =
      scenario === 'after-retry-key-expiry'
        ? 24 * 3_600_000
        : scenario === 'after-expiry'
          ? 11 * 60_000
          : scenario === 'repeated-interruption'
            ? 122_000
            : 61_000;
    assert.equal((await start(new Date(+at + elapsed)).exit).code, 0);
    const [row] = await w.deliveries(a.id);
    assert.ok(row);
    const terminal =
      scenario === 'after-expiry' ||
      scenario === 'after-retry-key-expiry' ||
      scenario === 'after-revocation';
    assert.equal(row.status, terminal ? 'DELIVERY_UNCERTAIN' : 'ACCEPTED');
    if (scenario === 'after-revocation') assert.match(row.reasonCode ?? '', /inactive/);
    if (!terminal) assert.equal(row.httpStatus, scenario === 'before-acceptance' ? 200 : 409);
    assert.equal(requests.length, terminal ? 1 : scenario === 'repeated-interruption' ? 3 : 2);
    assert.deepEqual(new Set(requests), new Set([row.retryKey]));
    assert.equal(accepted.size, 1);
    const ledger = await w.s.getQuotaMonth('2026-11');
    assert.equal(ledger?.committedTotal, 1);
    assert.equal(ledger?.committedSinceRead, 1);
    assert.equal(ledger?.reserved, 0);
  });
}
