/**
 * EP03 notification administration (owner only): persisted pause / resume / emergency stop,
 * delivery history with server-side redaction, worker state and a read-only dry-run plan.
 *
 * Controls are enforced by the worker (it re-reads the row before every claim and again right
 * before each push). A request LINE has already received cannot be recalled; the emergency
 * stop prevents every NEW attempt from the moment it is saved.
 */
import type {
  ControlState,
  DeliveryItemDto,
  DeliveryListDto,
  DeliveryStatus,
  NotificationControlDto,
  NotificationPlanDto,
  WorkerStateDto,
} from '@flow/shared';
import { normalizeControlReason } from '@flow/shared';
import { type Clock, ApiError, badRequest, conflictError } from '../core/context.js';
import { CONTROL_ID, NotificationEngine, readControl } from '../notifications/engine.js';
import { CLOCK_REFERENCE_MAX_AGE_MS } from '../notifications/clock-health.js';
import type { DeliveryRow, HeartbeatRow, Store, WorkspaceRow } from '../store/types.js';
import { audit } from './audit.js';
import { type Actor, appointmentViewScope, canViewAppointment, isOwner } from './policy.js';

export type ControlAction = 'pause' | 'resume' | 'emergency-stop';

/**
 * Redacted rows must not reveal what the item is: a reason or template that implies a bill
 * ("bill-paid", "bill-due") is replaced by a neutral value for viewers without content access.
 */
const CONTENT_REVEALING_REASONS = new Set(['bill-paid']);
export function safeReason(reason: string | null, content: boolean): string | null {
  return !content && reason && CONTENT_REVEALING_REASONS.has(reason)
    ? 'suppressed-by-rule'
    : reason;
}
export function safeTemplate<T extends string>(template: T | null, content: boolean): T | null {
  return content ? template : null;
}

const RUNNING_WINDOW_MS = 90_000;
const STALE_WINDOW_MS = 15 * 60_000;

function clockState(h: HeartbeatRow | null, now: Date, fresh: boolean): WorkerStateDto['clock'] {
  const measured = h?.clockCheckedAt ?? null;
  const age = measured ? now.getTime() - measured.getTime() : null;
  const reported = h?.clockStatus;
  let status: WorkerStateDto['clock']['status'] = 'unknown';
  if (h && !fresh) status = 'stale';
  else if (h && h.mode !== 'LIVE_TEST') status = 'not-configured';
  else if (reported === 'healthy')
    status = age === null || age < 0 || age >= CLOCK_REFERENCE_MAX_AGE_MS ? 'stale' : 'healthy';
  else if (reported === 'stale' || reported === 'degraded' || reported === 'unavailable')
    status = reported;
  return {
    status,
    checkedAt: measured?.toISOString() ?? null,
    offsetMs: h?.clockOffsetMs ?? null,
    ageSeconds: age !== null && age >= 0 ? Math.floor(age / 1000) : null,
    safeToDispatch: status === 'healthy',
  };
}

export function workerState(rows: HeartbeatRow[], now: Date): WorkerStateDto {
  const live = rows.filter((h) => !h.stoppedAt);
  const fresh = live.filter((h) => {
    const age = now.getTime() - h.lastBeatAt.getTime();
    return age >= 0 && age <= RUNNING_WINDOW_MS;
  });
  const h = fresh[0] ?? live[0] ?? null;
  const status: WorkerStateDto['status'] = fresh.length
    ? 'running'
    : live.length && h && now.getTime() - h.lastBeatAt.getTime() <= STALE_WINDOW_MS
      ? 'stale'
      : 'not-running';
  if (!h || status === 'not-running')
    return {
      status: 'not-running',
      instances: 0,
      startedAt: rows[0]?.startedAt.toISOString() ?? null,
      lastBeatAt: rows[0]?.lastBeatAt.toISOString() ?? null,
      uptimeSeconds: null,
      mode: null,
      version: null,
      lastTickAt: null,
      lastTickMs: null,
      lastReconcileAt: null,
      lastProviderSuccessAt: rows[0]?.lastProviderSuccessAt?.toISOString() ?? null,
      lastErrorClass: null,
      clock: clockState(null, now, false),
      liveTest: null,
    };
  return {
    status,
    instances: fresh.length,
    startedAt: h.startedAt.toISOString(),
    lastBeatAt: h.lastBeatAt.toISOString(),
    uptimeSeconds: Math.max(0, Math.round((now.getTime() - h.startedAt.getTime()) / 1000)),
    mode: h.mode,
    version: h.version,
    lastTickAt: h.lastTickAt?.toISOString() ?? null,
    lastTickMs: h.lastTickMs,
    lastReconcileAt: h.lastReconcileAt?.toISOString() ?? null,
    lastProviderSuccessAt: h.lastProviderSuccessAt?.toISOString() ?? null,
    lastErrorClass: h.lastErrorClass,
    clock: clockState(h, now, status === 'running'),
    liveTest:
      h.mode === 'LIVE_TEST' && h.liveTestCap !== null
        ? {
            cap: h.liveTestCap,
            used: 0,
            until: h.liveTestUntil?.toISOString() ?? null,
            allowList: h.allowListSize ?? 0,
          }
        : null,
  };
}

export class NotificationAdminService {
  constructor(
    private readonly store: Store,
    private readonly clock: Clock,
  ) {}

  async worker(): Promise<WorkerStateDto> {
    const now = this.clock();
    const rows = await this.store.listHeartbeats({
      since: new Date(now.getTime() - 24 * 3_600_000),
      limit: 10,
    });
    const w = workerState(rows, now);
    const session = rows.find((r) => r.liveSession && !r.stoppedAt)?.liveSession;
    if (w.liveTest && session)
      w.liveTest.used = await this.store.sumLiveSessionCost(session, [
        'SENDING',
        'ACCEPTED',
        'DELIVERY_UNCERTAIN',
      ]);
    return w;
  }

  async control(): Promise<NotificationControlDto> {
    const c = await readControl(this.store, this.clock());
    const by = c.changedByUserId ? await this.store.getUser(c.changedByUserId) : null;
    return {
      state: c.state,
      reasonTh: c.reason,
      changedAt: c.changedAt?.toISOString() ?? null,
      changedBy: by?.displayName ?? (c.changedByUserId ? '' : null),
      version: c.version,
      quarantineBefore: c.quarantineBefore?.toISOString() ?? null,
    };
  }

  /**
   * Owner-only state change (the route also requires a recent LINE login). Resuming from an
   * emergency stop needs an explicit `reviewed` confirmation. Every change is audited with the
   * previous and new state; no appointment data is recorded.
   */
  async setControl(
    actor: Actor,
    action: ControlAction,
    input: { reason: string; reviewed?: boolean; expectedVersion?: number },
  ): Promise<NotificationControlDto> {
    if (!isOwner(actor)) throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
    const reason = normalizeControlReason(input.reason);
    if (reason === null) throw badRequest('REASON_REQUIRED');
    const now = this.clock();
    await this.store.transaction(async (tx) => {
      const c = await readControl(tx, now);
      if (input.expectedVersion !== undefined && input.expectedVersion !== c.version)
        throw conflictError('CONTROL_CHANGED', 'The control state changed; reload and try again');
      let next: ControlState;
      if (action === 'pause') {
        if (c.state !== 'RUNNING')
          throw conflictError('INVALID_TRANSITION', 'Sending is not running');
        next = 'PAUSED';
      } else if (action === 'resume') {
        if (c.state === 'RUNNING')
          throw conflictError('INVALID_TRANSITION', 'Sending is already running');
        if (c.state === 'EMERGENCY_STOP' && input.reviewed !== true)
          throw badRequest('REVIEW_REQUIRED');
        next = 'RUNNING';
      } else {
        if (c.state === 'EMERGENCY_STOP')
          throw conflictError('INVALID_TRANSITION', 'Already stopped');
        next = 'EMERGENCY_STOP';
      }
      const updated = await tx.updateControl(c.version, {
        state: next,
        reason,
        changedByUserId: actor.user.id,
        changedAt: now,
        updatedAt: now,
      });
      if (!updated) throw conflictError('CONTROL_CHANGED');
      await audit(tx, {
        actorUserId: actor.user.id,
        action:
          action === 'pause'
            ? 'notifications.paused'
            : action === 'resume'
              ? 'notifications.resumed'
              : 'notifications.emergency_stop',
        resourceType: 'notification_control',
        meta: { fromStatus: c.state, toStatus: next, reason, version: updated.version },
        at: now,
      });
    });
    return this.control();
  }

  /** Delivery history with the same redaction rules as the Activity Center. */
  async deliveries(
    actor: Actor,
    q: { statuses?: DeliveryStatus[]; from?: Date; to?: Date; limit: number; offset: number },
  ): Promise<DeliveryListDto> {
    const appointmentIds = await this.store.visibleAppointmentIds(appointmentViewScope(actor));
    const rows = await this.store.listDeliveries({
      appointmentIds,
      ...(q.statuses ? { statuses: q.statuses } : {}),
      ...(q.from ? { fireFrom: q.from } : {}),
      ...(q.to ? { fireTo: q.to } : {}),
      order: 'desc',
      limit: q.limit + 1,
      offset: q.offset,
    });
    const page = rows.slice(0, q.limit);
    const items = await this.project(actor, page);
    const totals = await this.store.countDeliveries({
      appointmentIds,
      ...(q.from ? { fireFrom: q.from } : {}),
      ...(q.to ? { fireTo: q.to } : {}),
    });
    return { items, totals, hasMore: rows.length > q.limit, limit: q.limit, offset: q.offset };
  }

  async project(actor: Actor, rows: DeliveryRow[]): Promise<DeliveryItemDto[]> {
    const bundles = new Map(
      (await this.store.getAppointmentBundles([...new Set(rows.map((r) => r.appointmentId))])).map(
        (b) => [b.appointment.id, b],
      ),
    );
    const wsIds = [...new Set(rows.map((r) => r.workspaceId))];
    const ws = new Map<string, WorkspaceRow>(
      (wsIds.length
        ? await this.store.listWorkspaces({ ids: wsIds, limit: wsIds.length })
        : []
      ).map((w) => [w.id, w]),
    );
    const destIds = [...new Set(rows.map((r) => r.destinationId))];
    const dests = new Map(
      (destIds.length
        ? await this.store.listDestinations({ ids: destIds, limit: destIds.length })
        : []
      ).map((d) => [d.id, d]),
    );
    return rows.map((r) => {
      const b = bundles.get(r.appointmentId);
      const content = !!b && canViewAppointment(actor, b);
      const w = ws.get(r.workspaceId);
      const personal = w?.kind === 'PERSONAL';
      const hour = new Date(Math.floor(r.fireAt.getTime() / 3_600_000) * 3_600_000);
      const dest = dests.get(r.destinationId);
      return {
        id: r.id,
        fireAt: (content ? r.fireAt : hour).toISOString(),
        precision: content ? 'minute' : 'hour',
        status: r.status,
        reason: safeReason(r.reasonCode, content),
        attempts: r.attempts,
        destinationKind: dest?.kind ?? r.destinationKind,
        destinationLabel: dest?.kind === 'GROUP' && content ? dest.label : null,
        templateId: safeTemplate((r.templateId as DeliveryItemDto['templateId']) ?? null, content),
        mode: r.mode,
        estimatedCost: r.estimatedCost,
        httpStatus: r.httpStatus,
        firstAttemptAt: content ? (r.firstAttemptAt?.toISOString() ?? null) : null,
        acceptedAt: content ? (r.acceptedAt?.toISOString() ?? null) : null,
        completedAt: content ? (r.completedAt?.toISOString() ?? null) : null,
        workspace: {
          id: personal ? null : r.workspaceId,
          name: personal ? 'พื้นที่ส่วนตัวของสมาชิก' : (w?.name ?? ''),
          kind: w?.kind ?? 'CUSTOM',
        },
        itemKind: content && b ? b.appointment.kind : null,
        title: content && b ? b.appointment.title : null,
        redacted: !content,
      };
    });
  }

  /** Sanitized dry run of the next `hours` — evaluates eligibility, never sends anything. */
  async plan(actor: Actor, hours: number): Promise<NotificationPlanDto> {
    const now = this.clock();
    const engine = new NotificationEngine(
      { store: this.store, clock: this.clock, pusher: null, reader: null },
      {
        workerId: 'api-plan',
        mode: 'DRY_RUN',
        liveTest: null,
        lookaheadMs: hours * 3_600_000,
        batchSize: 0,
        leaseMs: 0,
        materializeLimit: 500,
        reconcileLimit: 0,
        quotaSafetyReserve: 0,
        quotaMaxAgeMs: 0,
        liffId: null,
        linkBase: 'https://flow.pdabliss.com',
        assetBaseUrl: null,
        retry: { baseMs: 0, maxMs: 0, maxAttempts: 0, jitter: 0 },
      },
    );
    const entries = await engine.plan(hours * 3_600_000, appointmentViewScope(actor));
    const bundles = new Map(
      (
        await this.store.getAppointmentBundles([...new Set(entries.map((e) => e.appointmentId))])
      ).map((b) => [b.appointment.id, b]),
    );
    const byReason: Record<string, number> = {};
    let cost = 0;
    let unknown = 0;
    const items = entries.slice(0, 200).map((e) => {
      const b = bundles.get(e.appointmentId);
      const content = !!b && canViewAppointment(actor, b);
      return {
        fireAt: (content
          ? e.fireAt
          : new Date(Math.floor(e.fireAt.getTime() / 3_600_000) * 3_600_000)
        ).toISOString(),
        precision: content ? ('minute' as const) : ('hour' as const),
        destinationKind: e.destinationKind,
        templateId: content ? (e.template ?? 'countdown') : null,
        eligible: e.eligible,
        reason: safeReason(e.reason, content),
        estimatedCost: e.estimatedCost,
        title: content && b ? b.appointment.title : null,
        redacted: !content,
      };
    });
    for (const e of entries) {
      if (!e.eligible) byReason[e.reason as string] = (byReason[e.reason as string] ?? 0) + 1;
      else if (e.estimatedCost === null) unknown += 1;
      else cost += e.estimatedCost;
    }
    return {
      generatedAt: now.toISOString(),
      windowHours: hours,
      items,
      eligible: entries.filter((e) => e.eligible).length,
      estimatedCost: cost,
      unknownCost: unknown,
      byReason,
    };
  }
}

export { CONTROL_ID };
