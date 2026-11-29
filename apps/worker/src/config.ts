/**
 * Worker configuration (EP03) — pure and fail-closed. Unknown or unsafe values refuse to start
 * instead of falling back to sending. Values are never echoed (some are near-secrets).
 *
 *   FLOW_OUTBOUND_MODE        DISABLED (default) | DRY_RUN | LIVE_TEST | PRODUCTION (refused in EP03)
 *   FLOW_WORKER_POLL_MS       2000 … 300000 (default 15000)
 *   FLOW_WORKER_BATCH         1 … 100 (default 20)
 *   FLOW_FLEX_ASSET_BASE_URL  https origin serving /line/sally-avatar.png (optional)
 *   LIVE_TEST only (all required):
 *   FLOW_LIVE_TEST_APPROVED   must be exactly "owner-approved"
 *   FLOW_LIVE_TEST_SESSION    label [a-z0-9-]{3,40}
 *   FLOW_LIVE_TEST_DESTINATIONS  1–5 FLOW destination UUIDs (never LINE ids)
 *   FLOW_LIVE_TEST_CAP        1 … 20 estimated billable recipients (default 5)
 *   FLOW_LIVE_TEST_UNTIL      ISO instant, in the future and at most 12 h ahead
 */
import {
  LIVE_TEST_DEFAULT_CAP,
  LIVE_TEST_MAX_CAP,
  LIVE_TEST_MAX_WINDOW_MS,
  OUTBOUND_MODES,
  type OutboundMode,
} from '@flow/shared';

export interface WorkerConfig {
  mode: OutboundMode;
  pollMs: number;
  batchSize: number;
  assetBaseUrl: string | null;
  liveTest: {
    session: string;
    cap: number;
    until: Date;
    allowList: ReadonlySet<string>;
  } | null;
}

export class WorkerConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid worker configuration:\n - ${problems.join('\n - ')}`);
    this.name = 'WorkerConfigError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function int(
  v: string | undefined,
  def: number,
  min: number,
  max: number,
  name: string,
  problems: string[],
) {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    problems.push(`${name}: must be an integer between ${min} and ${max}`);
    return def;
  }
  return n;
}

export function parseWorkerConfig(
  env: Record<string, string | undefined>,
  now: Date,
): WorkerConfig {
  const problems: string[] = [];
  const rawMode = (env.FLOW_OUTBOUND_MODE ?? 'DISABLED').trim().toUpperCase();
  const mode = (OUTBOUND_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as OutboundMode)
    : null;
  if (!mode) problems.push('FLOW_OUTBOUND_MODE: must be DISABLED, DRY_RUN or LIVE_TEST');
  if (mode === 'PRODUCTION')
    problems.push(
      'FLOW_OUTBOUND_MODE: PRODUCTION sending is not enabled in EP03 (EP05 release gate)',
    );
  const pollMs = int(
    env.FLOW_WORKER_POLL_MS,
    15_000,
    2000,
    300_000,
    'FLOW_WORKER_POLL_MS',
    problems,
  );
  const batchSize = int(env.FLOW_WORKER_BATCH, 20, 1, 100, 'FLOW_WORKER_BATCH', problems);
  let assetBaseUrl: string | null = null;
  if (env.FLOW_FLEX_ASSET_BASE_URL) {
    try {
      const u = new URL(env.FLOW_FLEX_ASSET_BASE_URL);
      if (u.protocol !== 'https:') problems.push('FLOW_FLEX_ASSET_BASE_URL: must be https');
      else assetBaseUrl = u.origin;
    } catch {
      problems.push('FLOW_FLEX_ASSET_BASE_URL: is not a valid URL');
    }
  }
  let liveTest: WorkerConfig['liveTest'] = null;
  if (mode === 'LIVE_TEST') {
    if (env.FLOW_LIVE_TEST_APPROVED !== 'owner-approved')
      problems.push('FLOW_LIVE_TEST_APPROVED: explicit owner approval is required for LIVE_TEST');
    const session = env.FLOW_LIVE_TEST_SESSION ?? '';
    if (!/^[a-z0-9-]{3,40}$/.test(session))
      problems.push('FLOW_LIVE_TEST_SESSION: required, [a-z0-9-]{3,40}');
    const ids = (env.FLOW_LIVE_TEST_DESTINATIONS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (ids.length < 1 || ids.length > 5 || ids.some((x) => !UUID.test(x)))
      problems.push('FLOW_LIVE_TEST_DESTINATIONS: 1–5 FLOW destination ids are required');
    const cap = int(
      env.FLOW_LIVE_TEST_CAP,
      LIVE_TEST_DEFAULT_CAP,
      1,
      LIVE_TEST_MAX_CAP,
      'FLOW_LIVE_TEST_CAP',
      problems,
    );
    const until = new Date(env.FLOW_LIVE_TEST_UNTIL ?? '');
    if (Number.isNaN(until.getTime())) problems.push('FLOW_LIVE_TEST_UNTIL: required ISO instant');
    else if (until.getTime() <= now.getTime())
      problems.push('FLOW_LIVE_TEST_UNTIL: must be in the future');
    else if (until.getTime() - now.getTime() > LIVE_TEST_MAX_WINDOW_MS)
      problems.push('FLOW_LIVE_TEST_UNTIL: the test window may be at most 12 hours');
    liveTest = { session, cap, until, allowList: new Set(ids) };
  }
  if (problems.length) throw new WorkerConfigError(problems);
  return { mode: mode as OutboundMode, pollMs, batchSize, assetBaseUrl, liveTest };
}
