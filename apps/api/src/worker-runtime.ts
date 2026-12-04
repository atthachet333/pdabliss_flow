/**
 * Worker runtime factory (EP03), imported by apps/worker as `@flow/api/worker-runtime`.
 * It wires the guarded MariaDB store, the notification engine and — ONLY in LIVE_TEST or an
 * owner-approved PRODUCTION policy (EP05) — the outbound push client. The worker process owns the loop, signals and heartbeat cadence.
 */
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OutboundMode } from '@flow/shared';
import { loadSecretFile, mergeEnv } from './config/secret-file.js';
import { DeploymentPolicyError } from './deployment/policy.js';
import { openRuntimeStore, RuntimeStartError } from './deployment/runtime.js';
import { loadActor } from './http/context.js';
import { createLineMessagingReader } from './line/messaging.js';
import { createLinePushClient } from './line/outbound.js';
import { DispatchClock } from './notifications/clock-health.js';
import { AppointmentService } from './domain/appointments.js';
import { SeriesService } from './domain/series.js';
import { audit } from './domain/audit.js';
import {
  DEFAULT_ENGINE_CONFIG,
  type EngineLog,
  type LiveTestConfig,
  NotificationEngine,
  type ProductionConfig,
  type TickResult,
} from './notifications/engine.js';
import type { HeartbeatRow, Store } from './store/types.js';

export const WORKER_VERSION = '0.4.0';
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export interface WorkerSettings {
  mode: OutboundMode;
  pollMs: number;
  batchSize: number;
  liveTest: LiveTestConfig | null;
  /** EP05: owner-approved PRODUCTION policy (null in every other mode). */
  production?: ProductionConfig | null;
  assetBaseUrl: string | null;
}

export interface WorkerRuntime {
  workerId: string;
  engine: NotificationEngine;
  store: Store;
  tick(stopping: () => boolean): Promise<TickResult>;
  heartbeat(extra: Partial<HeartbeatRow>): Promise<void>;
  extendSeries(): Promise<{ extended: number; created: number; paused: number }>;
  refreshQuota(): Promise<'ok' | 'unavailable' | 'skipped'>;
  close(): Promise<void>;
}

/** Secret file location actually loaded by loadWorkerEnv (null = none found). */
let loadedSecretFile: string | null = null;

/** Loads the external secret file + process env (process env wins), never echoing values. */
export function loadWorkerEnv(): Record<string, string | undefined> {
  const secrets = loadSecretFile({ projectRoot: PROJECT_ROOT });
  loadedSecretFile = secrets.file;
  return mergeEnv(secrets.values, process.env, secrets.dir);
}

/**
 * EP05 production activation check for a bounded LIVE_TEST canary: every approved destination
 * must exist in THIS database, be ACTIVE and be a private chat. Development allow-lists name
 * destinations that do not exist here and are refused. Group destinations are never accepted.
 */
export async function assertCanaryDestinations(
  store: Store,
  allowList: ReadonlySet<string>,
): Promise<void> {
  for (const id of allowList) {
    const d = await store.getDestination(id);
    if (!d) throw new Error('an approved canary destination does not exist in this database');
    if (d.kind !== 'PRIVATE_USER')
      throw new Error('group destinations are never accepted for a production canary');
    if (d.status !== 'ACTIVE') throw new Error('an approved canary destination is not ACTIVE');
  }
}

export async function createWorkerRuntime(
  env: Record<string, string | undefined>,
  settings: WorkerSettings,
  log: EngineLog,
): Promise<WorkerRuntime> {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not configured');
  const sends = settings.mode === 'LIVE_TEST' || settings.mode === 'PRODUCTION';
  if (sends && (env.NODE_ENV === 'test' || env.FLOW_DB_PURPOSE === 'test'))
    throw new Error(`${settings.mode} transport is disabled for test database environments`);
  const token = env.LINE_CHANNEL_ACCESS_TOKEN ?? null;
  if (settings.mode === 'LIVE_TEST' && (!token || !settings.liveTest))
    throw new Error('LIVE_TEST requires a LINE channel token and approved settings');
  if (settings.mode === 'PRODUCTION' && (!token || !settings.production))
    throw new Error('PRODUCTION requires a LINE channel token and an approved production policy');
  let opened;
  try {
    opened = await openRuntimeStore({
      env,
      processEnv: process.env,
      secretFile: loadedSecretFile,
      requireControl: true,
    });
  } catch (e) {
    if (e instanceof RuntimeStartError || e instanceof DeploymentPolicyError)
      throw new Error(e.message);
    throw new Error('database target refused');
  }
  if (!opened) throw new Error('DATABASE_URL is not configured');
  const store = opened.store;
  // PRODUCTION sending exists only on the production deployment target (never development,
  // test or rehearsal databases).
  if (
    settings.mode === 'PRODUCTION' &&
    !(opened.target.kind === 'deployment' && opened.target.policy.target === 'production')
  ) {
    await store.close().catch(() => undefined);
    throw new Error('PRODUCTION sending is only allowed on the production deployment target');
  }
  // AUD-003: the approval's cohort is read at start (logged, shown in the heartbeat) and
  // rechecked by the engine before every push. An empty cohort sends nothing (default deny).
  let cohortSize: number | null = null;
  if (settings.mode === 'PRODUCTION' && settings.production) {
    const p = settings.production;
    cohortSize = await store.countActiveCohortMembers(p.label);
    await audit(store, {
      actorUserId: null,
      action: 'notification.production.started',
      resourceType: 'notification_control',
      meta: {
        label: p.label,
        budget: p.monthlyBudget,
        until: p.until.toISOString(),
        cohort: cohortSize,
        kind: 'worker',
      },
      at: new Date(),
    });
    if (cohortSize === 0)
      log.warn({ label: p.label }, 'PRODUCTION cohort is empty: nothing will be sent');
  }
  if (opened.target.kind === 'deployment' && settings.mode === 'LIVE_TEST' && settings.liveTest) {
    try {
      await assertCanaryDestinations(store, settings.liveTest.allowList);
    } catch (e) {
      await store.close().catch(() => undefined);
      throw new Error(`production canary refused: ${e instanceof Error ? e.message : 'invalid'}`);
    }
  }
  const dispatchClock = new DispatchClock();
  const reader =
    sends && token
      ? createLineMessagingReader({
          accessToken: token,
          async quotaFetch(input, init) {
            const start = dispatchClock.capture();
            const response = await fetch(input, init);
            const end = dispatchClock.capture();
            if (response.ok)
              dispatchClock.observe(
                input,
                response.headers.get('date'),
                response.headers.get('age'),
                start,
                end,
              );
            return response;
          },
        })
      : null;
  const pusher = sends && token ? createLinePushClient({ accessToken: token }) : null;
  const workerId = `${hostname().slice(0, 24)}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const clock = () => new Date();
  const publicBase = env.PUBLIC_BASE_URL?.startsWith('https://') ? env.PUBLIC_BASE_URL : null;
  const engine = new NotificationEngine(
    {
      store,
      clock,
      dispatchClock: () => dispatchClock.health().bounds,
      allowGroupPush: false,
      pusher,
      reader,
      log,
    },
    {
      ...DEFAULT_ENGINE_CONFIG,
      workerId,
      mode: settings.mode,
      liveTest: settings.liveTest,
      production: settings.mode === 'PRODUCTION' ? (settings.production ?? null) : null,
      batchSize: settings.batchSize,
      liffId: env.LINE_LIFF_ID ?? null,
      linkBase: publicBase ?? DEFAULT_ENGINE_CONFIG.linkBase,
      assetBaseUrl: settings.assetBaseUrl,
    },
  );
  const appointments = new AppointmentService(store, clock, publicBase);
  const series = new SeriesService(store, clock, appointments, (id) => loadActor(store, id));
  appointments.series = series;
  const startedAt = clock();
  let ticks = 0;
  let lastTickAt: Date | null = null;
  let lastTickMs: number | null = null;
  let lastErrorClass: string | null = null;

  const beat = async (extra: Partial<HeartbeatRow>) => {
    const health = dispatchClock.health();
    await store.upsertHeartbeat({
      workerId,
      startedAt,
      lastBeatAt: clock(),
      stoppedAt: null,
      mode: settings.mode,
      version: WORKER_VERSION,
      ticks,
      lastTickAt,
      lastTickMs,
      lastReconcileAt: engine.lastReconcileAt,
      lastProviderSuccessAt: engine.lastProviderSuccessAt,
      lastErrorClass,
      liveTestCap: settings.liveTest?.cap ?? settings.production?.monthlyBudget ?? null,
      liveTestUntil: settings.liveTest?.until ?? settings.production?.until ?? null,
      liveSession: settings.liveTest?.session ?? settings.production?.label ?? null,
      allowListSize: settings.liveTest?.allowList.size ?? cohortSize,
      clockStatus: sends ? health.status : null,
      clockCheckedAt: health.checkedAt,
      clockOffsetMs:
        health.offsetMs !== null && Math.abs(health.offsetMs) <= 2_147_483_647
          ? health.offsetMs
          : null,
      ...extra,
    });
  };

  return {
    workerId,
    engine,
    store,
    async tick(stopping) {
      const t0 = Date.now();
      try {
        const r = await engine.tick({ stopping });
        lastErrorClass = null;
        return r;
      } catch (e) {
        lastErrorClass = e instanceof Error ? e.name.slice(0, 60) : 'unknown';
        throw e;
      } finally {
        ticks += 1;
        lastTickAt = clock();
        lastTickMs = Date.now() - t0;
      }
    },
    heartbeat: beat,
    extendSeries: () => series.extendAll(),
    async refreshQuota() {
      if (!sends) return 'skipped';
      dispatchClock.beginRefresh();
      let result: 'ok' | 'unavailable' = 'unavailable';
      try {
        result = await engine.refreshQuota();
        return result;
      } finally {
        dispatchClock.completeRefresh(result === 'ok');
      }
    },
    async close() {
      await store.close();
    },
  };
}
