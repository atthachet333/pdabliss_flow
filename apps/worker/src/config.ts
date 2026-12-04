/**
 * Worker configuration (EP03) — pure and fail-closed. Unknown or unsafe values refuse to start
 * instead of falling back to sending. Values are never echoed (some are near-secrets).
 *
 *   FLOW_OUTBOUND_MODE        DISABLED (default) | DRY_RUN | LIVE_TEST | PRODUCTION (EP05, gated)
 *   FLOW_WORKER_POLL_MS       2000 … 300000 (default 15000)
 *   FLOW_WORKER_BATCH         1 … 100 (default 20)
 *   FLOW_FLEX_ASSET_BASE_URL  https origin serving /line/sally-avatar.png (optional)
 *   LIVE_TEST only (all required):
 *   FLOW_LIVE_TEST_APPROVED   must be exactly "owner-approved"
 *   FLOW_LIVE_TEST_SESSION    label [a-z0-9-]{3,40}
 *   FLOW_LIVE_TEST_DESTINATIONS  1–5 FLOW destination UUIDs (never LINE ids)
 *   FLOW_LIVE_TEST_CAP        1 … 20 estimated billable recipients (default 5)
 *   FLOW_LIVE_TEST_UNTIL      ISO instant, in the future and at most 12 h ahead
 *
 *   PRODUCTION only (EP05; all approval values are non-secret):
 *   FLOW_PRODUCTION_APPROVED  exactly "owner-approved:production:<label>"
 *   FLOW_PRODUCTION_LABEL     [a-z0-9-]{3,24} (deliveries record "<label>-<YYYY-MM>")
 *   FLOW_PRODUCTION_UNTIL     ISO instant, future, at most 120 days ahead (approval expiry)
 *   FLOW_PRODUCTION_MONTHLY_BUDGET  1 … 300 billable recipient messages per month (default 150)
 *   FLOW_PRODUCTION_SAFETY_RESERVE  0 … 150 LINE quota units never spent (default 30)
 *   FLOW_PRODUCTION_HOURLY_LIMIT    1 … 100 circuit breaker (default 20)
 *   FLOW_PRODUCTION_DAILY_LIMIT     1 … 300 circuit breaker (default 60)
 *   PRODUCTION is refused without FLOW_DEPLOYMENT=production; groups are never sent.
 *
 * EP05 deployment targets (FLOW_DEPLOYMENT=production|rehearsal): DRY_RUN is refused on production; a LIVE_TEST canary requires
 * FLOW_LIVE_TEST_APPROVED=owner-approved:<target>:<session>, at most 2 private destinations,
 * cap ≤ 3 (default 1) and a window ≤ 2 h. The runtime additionally verifies that each
 * destination exists in the deployment database, is ACTIVE and is a private chat.
 */
import {
  LIVE_TEST_DEFAULT_CAP,
  LIVE_TEST_MAX_CAP,
  LIVE_TEST_MAX_WINDOW_MS,
  OUTBOUND_MODES,
  type OutboundMode,
  PRODUCTION_LIMITS,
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
    countEveryAttempt?: boolean;
  } | null;
  /** EP05 owner-approved PRODUCTION policy (null in every other mode). */
  production: {
    label: string;
    until: Date;
    monthlyBudget: number;
    safetyReserve: number;
    hourlyLimit: number;
    dailyLimit: number;
  } | null;
}

export class WorkerConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid worker configuration:\n - ${problems.join('\n - ')}`);
    this.name = 'WorkerConfigError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** EP05 bounded canary limits on a deployment target (production or rehearsal). */
export const DEPLOYMENT_CANARY_MAX_DESTINATIONS = 2;
export const DEPLOYMENT_CANARY_MAX_CAP = 3;
export const DEPLOYMENT_CANARY_MAX_WINDOW_MS = 2 * 3_600_000;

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
  if (!mode)
    problems.push('FLOW_OUTBOUND_MODE: must be DISABLED, DRY_RUN, LIVE_TEST or PRODUCTION');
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
  // EP05 deployment activation policy (FLOW_DEPLOYMENT is validated again by the runtime guard).
  const deployment =
    env.FLOW_DEPLOYMENT === 'production' || env.FLOW_DEPLOYMENT === 'rehearsal'
      ? env.FLOW_DEPLOYMENT
      : null;
  if (env.FLOW_DEPLOYMENT && !deployment)
    problems.push('FLOW_DEPLOYMENT: must be production or rehearsal');
  if (deployment === 'production' && mode === 'DRY_RUN')
    problems.push(
      'FLOW_OUTBOUND_MODE: DRY_RUN is refused on the production target (it would consume real reminders)',
    );
  let liveTest: WorkerConfig['liveTest'] = null;
  if (mode === 'LIVE_TEST') {
    const session = env.FLOW_LIVE_TEST_SESSION ?? '';
    // A development approval ("owner-approved") never authorizes a deployment canary: the
    // deployment approval names the target and the exact session.
    const approval = deployment ? `owner-approved:${deployment}:${session}` : 'owner-approved';
    if (env.FLOW_LIVE_TEST_APPROVED !== approval)
      problems.push(
        deployment
          ? 'FLOW_LIVE_TEST_APPROVED: a deployment canary needs its own target- and session-bound owner approval'
          : 'FLOW_LIVE_TEST_APPROVED: explicit owner approval is required for LIVE_TEST',
      );
    if (!/^[a-z0-9-]{3,40}$/.test(session))
      problems.push('FLOW_LIVE_TEST_SESSION: required, [a-z0-9-]{3,40}');
    const ids = (env.FLOW_LIVE_TEST_DESTINATIONS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const maxDestinations = deployment ? DEPLOYMENT_CANARY_MAX_DESTINATIONS : 5;
    if (ids.length < 1 || ids.length > maxDestinations || ids.some((x) => !UUID.test(x)))
      problems.push(
        `FLOW_LIVE_TEST_DESTINATIONS: 1–${maxDestinations} FLOW destination ids are required`,
      );
    const maxCap = deployment ? DEPLOYMENT_CANARY_MAX_CAP : LIVE_TEST_MAX_CAP;
    const cap = int(
      env.FLOW_LIVE_TEST_CAP,
      deployment ? 1 : LIVE_TEST_DEFAULT_CAP,
      1,
      maxCap,
      'FLOW_LIVE_TEST_CAP',
      problems,
    );
    const maxWindow = deployment ? DEPLOYMENT_CANARY_MAX_WINDOW_MS : LIVE_TEST_MAX_WINDOW_MS;
    const until = new Date(env.FLOW_LIVE_TEST_UNTIL ?? '');
    if (Number.isNaN(until.getTime())) problems.push('FLOW_LIVE_TEST_UNTIL: required ISO instant');
    else if (until.getTime() <= now.getTime())
      problems.push('FLOW_LIVE_TEST_UNTIL: must be in the future');
    else if (until.getTime() - now.getTime() > maxWindow)
      problems.push(
        `FLOW_LIVE_TEST_UNTIL: the test window may be at most ${maxWindow / 3_600_000} hours`,
      );
    // A deployment canary counts every attempt of the session, not only successful ones.
    liveTest = {
      session,
      cap,
      until,
      allowList: new Set(ids),
      ...(deployment ? { countEveryAttempt: true } : {}),
    };
  }
  let production: WorkerConfig['production'] = null;
  if (mode === 'PRODUCTION') {
    if (deployment !== 'production')
      problems.push(
        'FLOW_OUTBOUND_MODE: PRODUCTION is only allowed with FLOW_DEPLOYMENT=production',
      );
    const label = env.FLOW_PRODUCTION_LABEL ?? '';
    if (!/^[a-z0-9-]{3,24}$/.test(label))
      problems.push('FLOW_PRODUCTION_LABEL: required, [a-z0-9-]{3,24}');
    if (env.FLOW_PRODUCTION_APPROVED !== `owner-approved:production:${label}`)
      problems.push(
        'FLOW_PRODUCTION_APPROVED: PRODUCTION needs the owner approval for this target and label',
      );
    const until = new Date(env.FLOW_PRODUCTION_UNTIL ?? '');
    const maxMs = PRODUCTION_LIMITS.maxApprovalDays * 86_400_000;
    if (Number.isNaN(until.getTime()))
      problems.push('FLOW_PRODUCTION_UNTIL: required ISO instant (approval expiry)');
    else if (until.getTime() <= now.getTime())
      problems.push('FLOW_PRODUCTION_UNTIL: the approval has expired');
    else if (until.getTime() - now.getTime() > maxMs)
      problems.push(
        `FLOW_PRODUCTION_UNTIL: an approval may last at most ${PRODUCTION_LIMITS.maxApprovalDays} days`,
      );
    const L = PRODUCTION_LIMITS;
    const lim = (name: string, k: keyof Omit<typeof L, 'maxApprovalDays' | 'maxCohort'>) =>
      int(env[name], L[k].default, L[k].min, L[k].max, name, problems);
    production = {
      label,
      until,
      monthlyBudget: lim('FLOW_PRODUCTION_MONTHLY_BUDGET', 'monthlyBudget'),
      safetyReserve: lim('FLOW_PRODUCTION_SAFETY_RESERVE', 'safetyReserve'),
      hourlyLimit: lim('FLOW_PRODUCTION_HOURLY_LIMIT', 'hourlyLimit'),
      dailyLimit: lim('FLOW_PRODUCTION_DAILY_LIMIT', 'dailyLimit'),
    };
    if (production.hourlyLimit > production.dailyLimit)
      problems.push('FLOW_PRODUCTION_HOURLY_LIMIT: must not exceed the daily limit');
    if (production.dailyLimit > production.monthlyBudget)
      problems.push('FLOW_PRODUCTION_DAILY_LIMIT: must not exceed the monthly budget');
    if (production.monthlyBudget + production.safetyReserve > 300)
      problems.push(
        'FLOW_PRODUCTION_MONTHLY_BUDGET: budget + safety reserve must fit the 300-message free plan',
      );
  }
  if (problems.length) throw new WorkerConfigError(problems);
  return { mode: mode as OutboundMode, pollMs, batchSize, assetBaseUrl, liveTest, production };
}
