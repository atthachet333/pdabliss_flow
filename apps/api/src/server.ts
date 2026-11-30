import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { loadSecretFile, mergeEnv, SecretFileError } from './config/secret-file.js';
import { DbGuardError } from './db/guard.js';
import { DeploymentPolicyError } from './deployment/policy.js';
import { openRuntimeStore, RuntimeStartError } from './deployment/runtime.js';
import { EnvError, isAuthConfigured, isWebhookConfigured, loadEnv, type AppEnv } from './env.js';
import { HOUSEKEEPING_INTERVAL_MS, runHousekeeping } from './store/housekeeping.js';
import type { Store } from './store/types.js';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const SHUTDOWN_TIMEOUT_MS = 10_000;
const LOOPBACK_BIND = new Set(['127.0.0.1', '::1', 'localhost']);

async function main() {
  let env: AppEnv;
  let secretFileUsed = false;
  let store: Store | null = null;
  let deployment: string | null = null;
  let databaseTarget = 'not configured (auth and application routes answer 503)';
  try {
    // Real credentials come from the external secret file (never from the project folder).
    const secrets = loadSecretFile({ projectRoot: PROJECT_ROOT });
    secretFileUsed = secrets.file !== null;
    const merged = mergeEnv(secrets.values, process.env, secrets.dir);
    env = loadEnv(merged);
    // Development/test: pdabliss_flow_dev (or _test under NODE_ENV=test + FLOW_DB_PURPOSE=test).
    // NODE_ENV=production: only an explicit, host-bound deployment target (EP05) — never dev.
    // Fail closed: an unreachable or unexpected database stops start-up. There is no in-memory
    // fallback in the server — MemoryStore exists only inside automated tests.
    let opened;
    try {
      opened = await openRuntimeStore({
        env: merged,
        processEnv: process.env,
        secretFile: secrets.file,
        requireControl: true,
      });
    } catch (e) {
      if (e instanceof RuntimeStartError) {
        console.error(`FLOW API not started: ${e.message}.`);
        process.exit(1);
      }
      throw e;
    }
    if (opened) {
      store = opened.store;
      databaseTarget = opened.description;
      deployment = opened.target.kind === 'deployment' ? opened.target.policy.target : null;
      if (deployment && !LOOPBACK_BIND.has(env.host)) {
        console.error(
          'FLOW API not started: a deployment API must bind to loopback (API_HOST=127.0.0.1).',
        );
        await store.close().catch(() => undefined);
        process.exit(1);
      }
    }
  } catch (err) {
    if (
      err instanceof EnvError ||
      err instanceof SecretFileError ||
      err instanceof DbGuardError ||
      err instanceof DeploymentPolicyError
    ) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const app = buildApp({ env, store });
  app.log.info(
    {
      secretFile: secretFileUsed ? 'loaded' : 'not found',
      auth: isAuthConfigured(env.integration)
        ? 'configured'
        : 'not configured (auth routes answer 503)',
      webhook: isWebhookConfigured(env.integration)
        ? 'configured'
        : 'not configured (webhook answers 503)',
      messagingRead: env.integration?.line.channelAccessToken ? 'configured' : 'not configured',
      database: databaseTarget,
      deployment: deployment ?? 'none (development/test)',
      release: process.env.FLOW_RELEASE_ID ?? 'unidentified',
      outboundMessaging: 'handled by the notification worker',
    },
    'FLOW API integration status',
  );

  // Bounded storage (sessions, rate-limit windows, webhook ids, idempotency keys).
  const housekeeping = store
    ? setInterval(() => {
        runHousekeeping(store, new Date(), app.flowExtendSeries).then(
          (n) => app.log.info({ purged: n }, 'Housekeeping'),
          (e: unknown) =>
            app.log.warn(
              { errClass: e instanceof Error ? e.name : 'unknown' },
              'Housekeeping failed',
            ),
        );
      }, HOUSEKEEPING_INTERVAL_MS)
    : null;
  housekeeping?.unref();

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'Shutting down');
    const timer = setTimeout(() => {
      app.log.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();
    if (housekeeping) clearInterval(housekeeping);
    try {
      await app.close();
      await store?.close();
      process.exit(0);
    } catch (err) {
      app.log.error(
        { errClass: err instanceof Error ? err.name : 'unknown' },
        'Error during shutdown',
      );
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('message', (message) => {
    if (message === 'shutdown') void shutdown('IPC shutdown');
  });

  try {
    await app.listen({ host: env.host, port: env.port });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE') {
      app.log.error(
        `Port ${env.port} is already in use. Not terminating the other process — set API_PORT to a free port.`,
      );
    } else {
      app.log.error({ err }, 'Failed to start');
    }
    process.exit(1);
  }
}

void main();
