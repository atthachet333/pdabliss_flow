/**
 * PDA BLISS FLOW notification worker (EP03).
 *
 *   node apps/worker/dist/index.js            run until SIGINT/SIGTERM
 *   node apps/worker/dist/index.js --once     one tick (smoke test), then exit
 *
 * - No listening port. Talks to MariaDB (guarded: pdabliss_flow_dev, or _test under
 *   NODE_ENV=test + FLOW_DB_PURPOSE=test) and, ONLY in LIVE_TEST or an owner-approved
 *   PRODUCTION policy (EP05), to the LINE push API.
 * - Default outbound mode is DISABLED: due reminders are recorded as "not sent (outbound
 *   disabled)" and nothing leaves the computer.
 * - Poll loop with a fixed interval (no busy loop), heartbeat every tick, quota refresh every
 *   5 minutes in LIVE_TEST, recurring-series extension every 15 minutes.
 * - Graceful shutdown: stops claiming, hands back unstarted claims, waits for an in-flight
 *   push to be recorded, marks the heartbeat stopped. Logs are structured, bounded and never
 *   contain tokens, LINE ids or appointment content.
 */
import { pathToFileURL } from 'node:url';
import { parseWorkerConfig, WorkerConfigError } from './config.js';

export { parseWorkerConfig, WorkerConfigError } from './config.js';

const QUOTA_REFRESH_MS = 5 * 60_000;
const SERIES_EXTEND_MS = 15 * 60_000;

function log(level: 'info' | 'warn' | 'error', msg: string, obj: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), msg, ...obj });
  if (level === 'info') console.log(line);
  else console.error(line);
}

export async function main(argv: string[]): Promise<number> {
  const once = argv.includes('--once');
  const { loadWorkerEnv, createWorkerRuntime } = await import('@flow/api/worker-runtime');
  let env: Record<string, string | undefined>;
  let config;
  try {
    env = loadWorkerEnv();
    config = parseWorkerConfig(env, new Date());
  } catch (e) {
    log(
      'error',
      e instanceof WorkerConfigError ? e.message : 'worker configuration could not be loaded',
    );
    return 2;
  }
  let runtime;
  try {
    runtime = await createWorkerRuntime(
      env,
      {
        mode: config.mode,
        pollMs: config.pollMs,
        batchSize: config.batchSize,
        liveTest: config.liveTest,
        production: config.production,
        assetBaseUrl: config.assetBaseUrl,
      },
      { info: (o, m) => log('info', m, o), warn: (o, m) => log('warn', m, o) },
    );
  } catch (e) {
    log('error', `FLOW worker not started: ${e instanceof Error ? e.message : 'startup failed'}`);
    return 1;
  }
  log('info', 'FLOW worker started', {
    workerId: runtime.workerId,
    mode: config.mode,
    pollMs: config.pollMs,
    liveTest: config.liveTest
      ? {
          session: config.liveTest.session,
          cap: config.liveTest.cap,
          until: config.liveTest.until.toISOString(),
          destinations: config.liveTest.allowList.size,
        }
      : null,
    production: config.production
      ? {
          label: config.production.label,
          until: config.production.until.toISOString(),
          monthlyBudget: config.production.monthlyBudget,
          safetyReserve: config.production.safetyReserve,
          hourlyLimit: config.production.hourlyLimit,
          dailyLimit: config.production.dailyLimit,
        }
      : null,
  });

  let stopping = false;
  let wake: (() => void) | null = null;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log('info', 'FLOW worker stopping', { signal });
    wake?.();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGBREAK', () => stop('SIGBREAK'));
  process.on('message', (message) => {
    if (message === 'shutdown') stop('IPC shutdown');
  });

  let lastQuota = 0;
  let lastSeries = 0;
  let failures = 0;
  let exitCode = 0;
  try {
    while (!stopping) {
      const now = Date.now();
      try {
        if (now - lastQuota >= QUOTA_REFRESH_MS) {
          const q = await runtime.refreshQuota();
          if (q !== 'skipped') log(q === 'ok' ? 'info' : 'warn', 'quota refresh', { result: q });
          lastQuota = now;
        }
        if (now - lastSeries >= SERIES_EXTEND_MS) {
          const s = await runtime.extendSeries();
          if (s.created || s.extended) log('info', 'series extended', s);
          lastSeries = now;
        }
        const r = await runtime.tick(() => stopping);
        failures = 0;
        if (r.claimed || r.expired || r.recovered || r.reconciled || r.materialized)
          log('info', 'tick', { ...r });
      } catch (e) {
        failures += 1;
        log('warn', 'tick failed', { errClass: e instanceof Error ? e.name : 'unknown', failures });
      }
      await runtime.heartbeat({}).catch(() => undefined);
      if (once || stopping) break;
      // Back off on repeated failures (database down), never spin.
      const delay = Math.min(config.pollMs * 2 ** Math.min(failures, 4), 300_000);
      await new Promise<void>((r) => {
        const t = setTimeout(r, delay);
        wake = () => {
          clearTimeout(t);
          r();
        };
      });
      wake = null;
    }
    if (once && failures > 0) exitCode = 1;
  } finally {
    await runtime.heartbeat({ stoppedAt: new Date() }).catch(() => undefined);
    await runtime.close().catch(() => undefined);
    log('info', 'FLOW worker stopped', { workerId: runtime.workerId });
  }
  return exitCode;
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  void main(process.argv.slice(2)).then((code) => process.exit(code));
}
