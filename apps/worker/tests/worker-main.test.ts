/**
 * EP05 regression: under PM2 (fork mode) the worker script is loaded by PM2's container, so
 * process.argv[1] is not index.js and the direct-run check never fired — the process would stay
 * online without ever ticking. worker-main must run main() whatever argv[1] is.
 *
 * No database is touched: an invalid FLOW_OUTBOUND_MODE makes main() refuse at configuration
 * (exit 2). The old entry would load silently, log nothing and exit 0.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const SRC = resolve(import.meta.dirname, '../src');

function runViaContainer(entry: string): Promise<{ code: number | null; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'flow-worker-entry-'));
  // Stand-in for PM2's ProcessContainerFork.js: argv[1] is this file, which imports the entry.
  const container = join(dir, 'container.mjs');
  writeFileSync(
    container,
    `await import(${JSON.stringify(pathToFileURL(join(SRC, entry)).href)});\n`,
  );
  const env: Record<string, string | undefined> = { ...process.env, FLOW_OUTBOUND_MODE: 'BOGUS' };
  delete env.FLOW_ENV_FILE;
  delete env.DATABASE_URL;
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, ['--import', 'tsx', container], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error('worker entry did not finish within 30 s'));
    }, 30_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      ok({ code, out });
    });
  });
}

describe('worker process entry (EP05)', () => {
  it('runs main() when loaded by another module (PM2 container), not only on direct run', async () => {
    const r = await runViaContainer('worker-main.ts');
    // main()'s first statement imports @flow/api/worker-runtime (built api dist). With a build it
    // then refuses the invalid configuration (exit 2); in a source-only checkout the import itself
    // fails. Either way main() ran - unlike the direct-run entry below (exit 0, no output).
    assert.notEqual(r.code, 0, 'main() must run');
    assert.match(r.out, /Invalid worker configuration|@flow[\\/]api[\\/]dist[\\/]worker-runtime/);
  });

  it('documents the defect: the direct-run entry does nothing under a container', async () => {
    const r = await runViaContainer('index.ts');
    assert.equal(r.code, 0);
    assert.doesNotMatch(r.out, /Invalid worker configuration/);
  });
});
