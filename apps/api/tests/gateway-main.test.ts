/**
 * EP05 regression: under PM2 (fork mode) the gateway script is loaded by PM2's container, so
 * process.argv[1] is not gateway.js and the direct-run check never fired — the process stayed
 * online but bound nothing. gateway-main must start the gateway whatever argv[1] is.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { tempDir } from './helpers.js';

const SRC = resolve(import.meta.dirname, '../src');

function get(port: number, path: string): Promise<number> {
  return new Promise((ok, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      res.resume();
      ok(res.statusCode ?? 0);
    });
    req.on('error', fail);
    req.end();
  });
}

describe('gateway process entry (EP05)', () => {
  it('starts and listens when loaded by another module (PM2 container), not only on direct run', async () => {
    const dir = tempDir();
    // Stand-in for PM2's ProcessContainerFork.js: argv[1] is this file, which imports the entry.
    const container = join(dir, 'container.mjs');
    writeFileSync(
      container,
      `await import(${JSON.stringify(pathToFileURL(join(SRC, 'gateway-main.ts')).href)});\n`,
    );
    const child = spawn(process.execPath, ['--import', 'tsx', container], {
      env: { ...process.env, GATEWAY_PORT: '0', API_PORT: '9', GATEWAY_WEB_DIST: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const port = await new Promise<number>((ok, fail) => {
        const timer = setTimeout(
          () => fail(new Error('gateway did not start within 20 s')),
          20_000,
        );
        let out = '';
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          const m = /FLOW gateway on http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
          if (m) {
            clearTimeout(timer);
            ok(Number(m[1]));
          }
        });
        child.on('exit', (code) => fail(new Error(`gateway process exited early (${code})`)));
      });
      assert.ok(port > 0);
      // A non-API, non-app path proves the gateway itself answers (404 by design).
      assert.equal(await get(port, '/definitely-not-a-route'), 404);
    } finally {
      child.kill();
    }
  });
});
