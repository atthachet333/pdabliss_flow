/**
 * EP05 FLOW monitor (independent audit AUD-004). Runs from a FLOW-only Windows Scheduled Task
 * (scripts/flow-monitor.ps1 → flow-admin monitor) without any coding-agent session and without the
 * notification worker it watches.
 *
 * Levels:
 *  - OK / INFO   nothing to do (INFO = expected state worth showing, e.g. EMERGENCY_STOP while idle)
 *  - WARNING     operational problem: an incident is opened and an alert raised; sending continues
 *                (worker down, stale heartbeat, clock, backup, disk, quota unreadable, expiry soon)
 *  - CRITICAL    continuing to send is unsafe: the incident is opened, alerted AND contained once
 *                with an audited EMERGENCY_STOP (`kind: monitor`). Never resumed automatically.
 *
 * Incidents are deduplicated (one OPEN incident per check; repeats only bump lastSeenAt and the
 * count), close themselves when the check is healthy again, and closing never resumes sending:
 * the owner's reviewed resume in the Owner Console is the only way back to RUNNING.
 * Details are sanitized one-liners: counts, states and times only — never appointment content,
 * names, LINE identifiers or secrets.
 */
import { randomUUID } from 'node:crypto';
import { PRODUCTION_BREAKERS, quotaMonthKey } from '@flow/shared';
import type { LineMessagingReader } from '../line/messaging.js';
import { readControl, setEmergencyStop } from '../notifications/engine.js';
import type {
  DeliveryStatus,
  HeartbeatRow,
  MonitorCheckRow,
  MonitorLevel,
  Store,
} from '../store/types.js';

/** Facts only the Windows host can see, collected by scripts/flow-monitor.ps1 (all optional). */
export interface HostFacts {
  collectedAt?: string;
  /** PM2 view of flow-worker; null = not registered; undefined = PM2 not readable. */
  worker?: {
    status: string;
    restarts: number | null;
    mode: string | null;
    label: string | null;
  } | null;
  /** Mode of the latest approved worker launch (deployment journal): what SHOULD be running. */
  expectedMode?: 'DISABLED' | 'PRODUCTION' | 'LIVE_TEST' | 'DRY_RUN' | null;
  backup?: {
    latestBackupAt: string | null;
    lastRunAt: string | null;
    lastResult: number | null;
  } | null;
  disks?: { drive: string; freeGB: number | null }[];
  clock?: { offsetSeconds: number | null; service: string | null } | null;
  previousRun?: { at: string | null; exitCode: number | null } | null;
}

export interface MonitorThresholds {
  heartbeatFreshMs: number;
  heartbeatStaleMs: number;
  restartWarn: number;
  backupMaxAgeMs: number;
  diskWarnGB: number;
  clockWarnSeconds: number;
  expiryWarnMs: number;
  discrepancyWarn: number;
  discrepancyCritical: number;
  budgetWarnRatio: number;
  inFlightStuckMs: number;
  dueBacklogMs: number;
}

export const DEFAULT_THRESHOLDS: MonitorThresholds = {
  heartbeatFreshMs: 90_000,
  heartbeatStaleMs: 15 * 60_000,
  restartWarn: 5,
  backupMaxAgeMs: 26 * 3_600_000,
  diskWarnGB: 10,
  clockWarnSeconds: 1,
  expiryWarnMs: 48 * 3_600_000,
  discrepancyWarn: 1,
  discrepancyCritical: 3,
  budgetWarnRatio: 0.8,
  inFlightStuckMs: 5 * 60_000,
  dueBacklogMs: 5 * 60_000,
};

/** The scheduled task runs every 5 minutes; older than this = the monitor itself is not running. */
export const MONITOR_STALE_MS = 20 * 60_000;
export const MONITOR_RUN_CHECK = 'monitor.run';

export interface CheckResult {
  name: string;
  level: MonitorLevel;
  detail: string;
}

export interface MonitorAlert {
  check: string;
  level: MonitorLevel;
  detail: string;
  incidentId: string;
  kind: 'opened' | 'escalated';
}

export interface MonitorRunResult {
  at: string;
  level: MonitorLevel;
  checks: CheckResult[];
  alerts: MonitorAlert[];
  contained: boolean;
  resolved: string[];
}

const RANK: Record<MonitorLevel, number> = { OK: 0, INFO: 1, UNKNOWN: 2, WARNING: 3, CRITICAL: 4 };
export const worstLevel = (levels: MonitorLevel[]): MonitorLevel =>
  levels.reduce<MonitorLevel>((w, l) => (RANK[l] > RANK[w] ? l : w), 'OK');

const SENDING_MODES = new Set(['LIVE_TEST', 'PRODUCTION']);
const TRANSPORT: DeliveryStatus[] = [
  'SENDING',
  'ACCEPTED',
  'DELIVERY_UNCERTAIN',
  'RETRY_PENDING',
  'FAILED',
];
const clip = (s: string) => s.replace(/\s+/g, ' ').slice(0, 200);
const mins = (ms: number) => `${Math.round(ms / 60_000)} min`;
const hrs = (ms: number) => `${Math.round(ms / 3_600_000)} h`;

function freshWorker(rows: HeartbeatRow[], now: Date, maxAgeMs: number): HeartbeatRow | null {
  return (
    rows.find((h) => !h.stoppedAt && now.getTime() - h.lastBeatAt.getTime() <= maxAgeMs) ?? null
  );
}

/** Evaluates every check. Read-only: nothing is written here. */
export async function evaluateChecks(deps: {
  store: Store;
  reader: LineMessagingReader | null;
  now: Date;
  facts: HostFacts;
  thresholds?: Partial<MonitorThresholds>;
}): Promise<CheckResult[]> {
  const { store, reader, now, facts } = deps;
  const t = { ...DEFAULT_THRESHOLDS, ...deps.thresholds };
  const out: CheckResult[] = [];
  const add = (name: string, level: MonitorLevel, detail: string) =>
    out.push({ name, level, detail: clip(detail) });

  const control = await readControl(store, now);
  const beats = await store.listHeartbeats({
    since: new Date(now.getTime() - 24 * 3_600_000),
    limit: 10,
  });
  const fresh = freshWorker(beats, now, t.heartbeatFreshMs);
  const recent = freshWorker(beats, now, t.heartbeatStaleMs);
  const sendingWorker = fresh && SENDING_MODES.has(fresh.mode) ? fresh : null;
  const expected = facts.expectedMode ?? null;

  // worker process (PM2, from the host)
  if (facts.worker === undefined) add('worker.process', 'UNKNOWN', 'PM2 state not collected');
  else if (facts.worker === null)
    add('worker.process', 'WARNING', 'flow-worker is not registered in PM2');
  else if (facts.worker.status !== 'online')
    add(
      'worker.process',
      'WARNING',
      `flow-worker ${facts.worker.status} (restarts ${facts.worker.restarts ?? '?'})`,
    );
  else if ((facts.worker.restarts ?? 0) >= t.restartWarn)
    add(
      'worker.process',
      'WARNING',
      `flow-worker online but restarted ${facts.worker.restarts} times`,
    );
  else
    add(
      'worker.process',
      'OK',
      `flow-worker online mode=${facts.worker.mode ?? '?'} restarts=${facts.worker.restarts ?? 0}`,
    );

  // heartbeat freshness
  if (fresh)
    add(
      'worker.heartbeat',
      'OK',
      `fresh (${Math.round((now.getTime() - fresh.lastBeatAt.getTime()) / 1000)} s) mode=${fresh.mode}`,
    );
  else if (recent)
    add(
      'worker.heartbeat',
      'WARNING',
      `stale: last beat ${mins(now.getTime() - recent.lastBeatAt.getTime())} ago`,
    );
  else add('worker.heartbeat', 'WARNING', 'no worker heartbeat in the last 15 minutes');

  // outbound mode: a sending worker that was not launched as approved is unsafe
  const observed = fresh?.mode ?? facts.worker?.mode ?? null;
  if (facts.expectedMode === undefined)
    add('worker.mode', 'UNKNOWN', `mode ${observed ?? 'unknown'}; approved launch not collected`);
  else if (observed && SENDING_MODES.has(observed) && expected !== observed)
    add(
      'worker.mode',
      'CRITICAL',
      `worker reports ${observed} but the approved launch is ${expected ?? 'unknown'}`,
    );
  else if (expected && observed && expected !== observed)
    add('worker.mode', 'WARNING', `approved launch ${expected}, worker reports ${observed}`);
  else
    add('worker.mode', 'OK', `mode ${observed ?? 'unknown'} (approved ${expected ?? 'unknown'})`);

  // delivery control
  add(
    'delivery.control',
    control.state === 'RUNNING' ? 'OK' : 'INFO',
    `${control.state} v${control.version}${control.reason ? ` — ${control.reason}` : ''}`.replace(
      /[\r\n]/g,
      ' ',
    ),
  );

  // production authorization expiry
  if (sendingWorker?.mode === 'PRODUCTION') {
    const until = sendingWorker.liveTestUntil;
    const left = until ? until.getTime() - now.getTime() : null;
    if (left === null)
      add('production.authorization', 'WARNING', 'PRODUCTION worker reports no expiry');
    else if (left <= 0)
      add(
        'production.authorization',
        'WARNING',
        `approval ${sendingWorker.liveSession ?? ''} expired; nothing is sent`,
      );
    else if (left <= t.expiryWarnMs)
      add(
        'production.authorization',
        'WARNING',
        `approval ${sendingWorker.liveSession ?? ''} expires in ${hrs(left)}`,
      );
    else
      add(
        'production.authorization',
        'OK',
        `approval ${sendingWorker.liveSession ?? ''} valid for ${hrs(left)}`,
      );
  } else add('production.authorization', 'INFO', 'no PRODUCTION worker running');

  // clock
  const off = facts.clock?.offsetSeconds ?? null;
  const workerClock = sendingWorker?.clockStatus ?? null;
  if (off !== null && Math.abs(off) >= t.clockWarnSeconds)
    add(
      'clock',
      'WARNING',
      `server clock offset ${off.toFixed(3)} s (sending holds itself when unsafe)`,
    );
  else if (facts.clock && facts.clock.service && facts.clock.service !== 'Running')
    add('clock', 'WARNING', `Windows Time service ${facts.clock.service}`);
  else if (sendingWorker && workerClock && workerClock !== 'healthy')
    add('clock', 'WARNING', `worker clock status ${workerClock} (dispatch held)`);
  else
    add(
      'clock',
      off === null && !workerClock ? 'UNKNOWN' : 'OK',
      `offset ${off === null ? 'n/a' : `${off.toFixed(3)} s`} worker=${workerClock ?? 'n/a'}`,
    );

  // durable delivery safety (same definitions as the engine's breakers)
  const resumedAt = control.changedAt ?? new Date(0);
  const uncertain = await store.countSendOutcomes({
    statuses: ['DELIVERY_UNCERTAIN'],
    since: resumedAt,
  });
  add(
    'delivery.uncertain',
    uncertain > 0 ? 'CRITICAL' : 'OK',
    uncertain > 0
      ? `${uncertain} delivery(ies) in an uncertain state since the last resume`
      : 'none since the last resume',
  );
  const windowStart = new Date(now.getTime() - PRODUCTION_BREAKERS.failedWindowMs);
  const failed = await store.countSendOutcomes({
    statuses: ['FAILED'],
    since: windowStart > resumedAt ? windowStart : resumedAt,
  });
  add(
    'delivery.failures',
    failed >= PRODUCTION_BREAKERS.failedTrip ? 'CRITICAL' : failed > 0 ? 'WARNING' : 'OK',
    `${failed} failed in the last ${mins(PRODUCTION_BREAKERS.failedWindowMs)}`,
  );

  // unexpected sending activity
  const hour = await store.countSendOutcomes({
    statuses: TRANSPORT,
    since: new Date(now.getTime() - 3_600_000),
  });
  const day = await store.countSendOutcomes({
    statuses: TRANSPORT,
    since: new Date(now.getTime() - 24 * 3_600_000),
  });
  // Unknown expectations never contain (only a positive mismatch does).
  const sendingExpected =
    facts.expectedMode === undefined ||
    expected === 'PRODUCTION' ||
    expected === 'LIVE_TEST' ||
    !!sendingWorker;
  if (hour > 0 && !sendingExpected)
    add(
      'delivery.activity',
      'CRITICAL',
      `${hour} send attempt(s) in the last hour without an approved sending worker`,
    );
  else add('delivery.activity', 'OK', `last hour ${hour}, last 24 h ${day} send attempt(s)`);

  // in-flight / backlog
  const stuck = await store.listDeliveries({ statuses: ['CLAIMED', 'SENDING'], limit: 50 });
  const stuckOld = stuck.filter(
    (d) => d.leaseUntil && now.getTime() - d.leaseUntil.getTime() > t.inFlightStuckMs,
  ).length;
  const due =
    control.state === 'RUNNING' && sendingWorker
      ? await store.oldestDue(new Date(now.getTime() - t.dueBacklogMs))
      : null;
  if (stuckOld)
    add(
      'delivery.backlog',
      'WARNING',
      `${stuckOld} claim(s) past their lease by more than ${mins(t.inFlightStuckMs)}`,
    );
  else if (due)
    add(
      'delivery.backlog',
      'WARNING',
      `due reminders waiting since ${mins(now.getTime() - due.getTime())}`,
    );
  else add('delivery.backlog', 'OK', `${stuck.length} in flight`);

  // quota: FLOW ledger vs LINE, budget
  const month = quotaMonthKey(now);
  const ledger = await store.getQuotaMonth(month);
  const committed = ledger?.committedTotal ?? 0;
  const budget = sendingWorker?.mode === 'PRODUCTION' ? sendingWorker.liveTestCap : null;
  let used: number | null = null;
  let limit: number | null = null;
  if (reader) {
    try {
      const [q, u] = await Promise.all([reader.getQuota(), reader.getConsumption()]);
      used = Math.max(u.totalUsage, ledger?.providerUsed ?? 0);
      limit = q.type === 'limited' ? (q.value ?? 0) : null;
    } catch {
      used = null;
    }
  }
  if (!reader) add('quota.line', 'UNKNOWN', 'LINE quota reader not configured');
  else if (used === null) add('quota.line', 'WARNING', 'LINE quota could not be read');
  else {
    const gap = used - committed;
    const base = `LINE ${used}/${limit ?? '∞'}, FLOW committed ${committed}${budget ? ` of budget ${budget}` : ''}`;
    if (gap >= t.discrepancyCritical)
      add('quota.line', 'CRITICAL', `${base}: ${gap} message(s) not sent by FLOW`);
    else if (gap >= t.discrepancyWarn) add('quota.line', 'WARNING', `${base}: discrepancy ${gap}`);
    else add('quota.line', 'OK', base);
  }
  if (budget && committed > budget)
    add(
      'quota.budget',
      'CRITICAL',
      `FLOW committed ${committed} exceeds the approved budget ${budget}`,
    );
  else if (budget && committed >= budget * t.budgetWarnRatio)
    add('quota.budget', 'WARNING', `FLOW committed ${committed} of budget ${budget}`);
  else
    add(
      'quota.budget',
      budget ? 'OK' : 'INFO',
      budget
        ? `FLOW committed ${committed} of budget ${budget}`
        : `FLOW committed ${committed} this month (no PRODUCTION budget active)`,
    );

  // backup
  const b = facts.backup;
  if (b === undefined) add('backup', 'UNKNOWN', 'backup state not collected');
  else if (!b || !b.latestBackupAt) add('backup', 'WARNING', 'no encrypted backup found');
  else {
    const age = now.getTime() - Date.parse(b.latestBackupAt);
    if (b.lastResult !== null && b.lastResult !== 0)
      add('backup', 'WARNING', `last nightly backup run failed (exit ${b.lastResult})`);
    else if (!(age >= 0) || age > t.backupMaxAgeMs)
      add('backup', 'WARNING', `latest verified backup is ${hrs(age)} old`);
    else add('backup', 'OK', `latest backup ${hrs(age)} old`);
  }

  // disk
  if (!facts.disks?.length) add('disk', 'UNKNOWN', 'disk space not collected');
  else {
    const low = facts.disks.filter((d) => d.freeGB !== null && d.freeGB < t.diskWarnGB);
    add(
      'disk',
      low.length ? 'WARNING' : 'OK',
      facts.disks.map((d) => `${d.drive} ${d.freeGB ?? '?'} GB free`).join(', '),
    );
  }

  // the monitor's own previous run
  const prev = facts.previousRun;
  if (prev && prev.exitCode !== null && prev.exitCode !== 0 && prev.exitCode !== 2)
    add('monitor.previous', 'WARNING', `previous monitor run failed (exit ${prev.exitCode})`);
  else add('monitor.previous', 'OK', prev?.at ? `previous run ${prev.at}` : 'first run');

  return out;
}

/**
 * One monitor run: evaluate, persist the latest result per check, open/update/resolve incidents,
 * contain CRITICAL conditions once (audited EMERGENCY_STOP) and return the alerts to raise.
 */
export async function runMonitor(deps: {
  store: Store;
  reader: LineMessagingReader | null;
  now: Date;
  facts: HostFacts;
  thresholds?: Partial<MonitorThresholds>;
}): Promise<MonitorRunResult> {
  const { store, now } = deps;
  const checks = await evaluateChecks(deps);
  const previous = new Map((await store.listMonitorChecks()).map((c) => [c.name, c]));
  const alerts: MonitorAlert[] = [];
  const resolved: string[] = [];
  let contained = false;

  const critical = checks.filter((c) => c.level === 'CRITICAL');
  if (critical.length) {
    const reason = critical.map((c) => c.name).join(', ');
    contained = await setEmergencyStop(store, now, reason, 'monitor');
  }

  for (const c of checks) {
    const before = previous.get(c.name);
    const row: MonitorCheckRow = {
      name: c.name,
      level: c.level,
      detail: c.detail,
      observedAt: now,
      changedAt: before && before.level === c.level ? before.changedAt : now,
    };
    await store.upsertMonitorCheck(row);
    const open = await store.getOpenIncident(c.name);
    if (c.level === 'WARNING' || c.level === 'CRITICAL') {
      if (!open) {
        const id = randomUUID();
        await store.insertIncident({
          id,
          checkName: c.name,
          level: c.level,
          status: 'OPEN',
          detail: c.detail,
          openedAt: now,
          lastSeenAt: now,
          occurrences: 1,
          contained: c.level === 'CRITICAL',
          alertedAt: null,
          resolvedAt: null,
        });
        alerts.push({
          check: c.name,
          level: c.level,
          detail: c.detail,
          incidentId: id,
          kind: 'opened',
        });
      } else {
        const escalated = c.level === 'CRITICAL' && open.level !== 'CRITICAL';
        await store.updateIncident(open.id, {
          lastSeenAt: now,
          occurrences: open.occurrences + 1,
          detail: c.detail,
          ...(escalated ? { level: 'CRITICAL' as const, contained: true } : {}),
        });
        if (escalated)
          alerts.push({
            check: c.name,
            level: c.level,
            detail: c.detail,
            incidentId: open.id,
            kind: 'escalated',
          });
      }
    } else if (open && c.level !== 'UNKNOWN') {
      // Healthy again: close the incident. This never resumes sending.
      await store.updateIncident(open.id, { status: 'RESOLVED', resolvedAt: now, lastSeenAt: now });
      resolved.push(c.name);
    }
  }
  const level = worstLevel(checks.map((c) => c.level));
  await store.upsertMonitorCheck({
    name: MONITOR_RUN_CHECK,
    level,
    detail: clip(
      `run completed: ${checks.length} checks, ${alerts.length} new alert(s)${contained ? ', contained' : ''}`,
    ),
    observedAt: now,
    changedAt: now,
  });
  return { at: now.toISOString(), level, checks, alerts, contained, resolved };
}
