/**
 * EP03 notification engine: the MariaDB-backed queue between calculated reminders
 * (reminder_rules, EP02) and LINE pushes. Used by apps/worker (dispatch) and by the API
 * (read-only dry-run plan). See docs/EP03-NOTIFICATION-ARCHITECTURE.md.
 *
 * One tick (bounded, idempotent, safe to interrupt at any point):
 *   1. expire     queued deliveries more than 10 minutes past fireAt → EXPIRED (never sent late)
 *   2. recover    expired leases: CLAIMED → re-queued; SENDING → retried with the SAME retry key
 *                 (LINE answers 409 if it had accepted) or DELIVERY_UNCERTAIN when stale
 *   3. materialize SCHEDULED rules within the lookahead → one delivery per destination
 *                 (INSERT … skip duplicates on the SHA-256 identity)
 *   4. reconcile  queued deliveries re-evaluated (cancelled, paid, superseded, revoked …)
 *   5. dispatch   claim due rows (FOR UPDATE SKIP LOCKED), re-evaluate with fresh reads, apply
 *                 the outbound mode, reserve quota under a row lock, push once, record outcome
 * Pause / emergency stop: no claims, no pushes; queued rows stay queued and expire normally.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  buildSallyMessage,
  decideQuota,
  DEFAULT_RETRY_POLICY,
  DELIVERY_STATUSES,
  type DeliveryReason,
  deliveryIdentity,
  nextRetryAt,
  type OutboundMode,
  PRODUCTION_BREAKERS,
  PRODUCTION_LIMITS,
  quotaMonthKey,
  REMINDER_STALE_AFTER_MS,
  RETRY_KEY_VALIDITY_MS,
  type RetryPolicyOptions,
  type SallyTemplateId,
  validateSallyMessage,
  zonedLocalToUtc,
} from '@flow/shared';
import type { Clock } from '../core/context.js';
import type { LineMessagingReader } from '../line/messaging.js';
import type { LinePusher, PushOutcome } from '../line/outbound.js';
import type {
  CohortMemberRow,
  ControlRow,
  DeliveryPatch,
  DeliveryRow,
  AppointmentViewScope,
  DeliveryStatus,
  QuotaMonthRow,
  Store,
} from '../store/types.js';
import { audit } from '../domain/audit.js';
import { retryWriteConflict } from '../domain/transaction.js';
import { type EligibleContext, EvalCache, evaluateDelivery, terminalFor } from './evaluate.js';
import { reviveDeliveries } from './reconcile.js';

export const CONTROL_ID = 'global';
const QUEUED: DeliveryStatus[] = ['PENDING', 'RETRY_PENDING'];
const MAX_PUSH_TIMEOUT_MS = 30_000;
const INVALIDATED_DURING_SEND = new Set([
  'creator-inactive',
  'recipient-inactive',
  'destination-not-authorized',
  'destination-inactive',
]);

/**
 * FLOW keys its ledger in Bangkok time. LINE does not specify the monthly counter's reset
 * timezone in the API reference. Hold across every civil midnight that could reset it.
 */
export function unambiguousQuotaMonth(earliest: Date, latest: Date): string | null {
  const hour = 3_600_000;
  const utcMonth = (time: number) => new Date(time).toISOString().slice(0, 7);
  return utcMonth(earliest.getTime() - 12 * hour) === utcMonth(latest.getTime() + 14 * hour)
    ? quotaMonthKey(latest)
    : null;
}

function canRetryInMonth(d: DeliveryRow, earliest: Date, latest = earliest): boolean {
  return (
    !!d.firstAttemptAt &&
    latest.getTime() + MAX_PUSH_TIMEOUT_MS < d.firstAttemptAt.getTime() + RETRY_KEY_VALIDITY_MS &&
    latest < d.expiresAt &&
    d.quotaMonth !== null &&
    unambiguousQuotaMonth(earliest, latest) === d.quotaMonth
  );
}
/** Statuses whose cost counts against a live-test cap (conservative). */
const LIVE_COUNTED: DeliveryStatus[] = [
  'CLAIMED',
  'SENDING',
  'ACCEPTED',
  'DELIVERY_UNCERTAIN',
  'RETRY_PENDING',
];

export interface LiveTestConfig {
  /** Label of the approved session (stored on every delivery it sends). */
  session: string;
  /** Hard cap of estimated billable recipient messages for the whole session. */
  cap: number;
  until: Date;
  /** Approved destination ids (FLOW UUIDs, never LINE ids). */
  allowList: ReadonlySet<string>;
  /**
   * EP05 deployment canary: every delivery that ever reached transport under this session counts
   * against the cap, whatever its later status (a rejected FAILED attempt included). The count
   * lives in the database, so it holds across retries, restarts and new worker processes.
   */
  countEveryAttempt?: boolean;
}

/**
 * EP05 PRODUCTION sending policy (owner-approved, target-bound).
 *  - Recipients: only an ACTIVE member of the owner-approved beta cohort named by `label`
 *    (notification_cohort_members), rechecked under a row lock right before transport, on top of
 *    the normal send-time authorization. No cohort → nothing is sent. Groups are never sent.
 *  - Monthly budget: FLOW's quota-month ledger (committed + reserved, every mode and label), read
 *    under its row lock. A new label, a renewed approval, a restart or another worker shares the
 *    same count; a lower budget never adds capacity. `liveSession` `<label>-<YYYY-MM>` is audit
 *    metadata only.
 *  - Circuit breakers (durable, counted from delivery rows since the owner's last resume): the
 *    hourly/daily limit, any DELIVERY_UNCERTAIN, or PRODUCTION_BREAKERS.failedTrip FAILED within
 *    the window set EMERGENCY_STOP at once and stop the current batch.
 */
export interface ProductionConfig {
  /** Approval label [a-z0-9-]{3,24}; stored on deliveries as `<label>-<YYYY-MM>`. */
  label: string;
  /** The approval expires; nothing is sent at or after this instant. */
  until: Date;
  monthlyBudget: number;
  /** LINE quota units that are never spent (on top of the engine's own reserve). */
  safetyReserve: number;
  hourlyLimit: number;
  dailyLimit: number;
}

/** Statuses that reached (or may have reached) LINE: counted by the production rate breakers. */
const RATE_COUNTED: DeliveryStatus[] = [
  'SENDING',
  'ACCEPTED',
  'DELIVERY_UNCERTAIN',
  'RETRY_PENDING',
  'FAILED',
];

export interface EngineConfig {
  workerId: string;
  mode: OutboundMode;
  liveTest: LiveTestConfig | null;
  /** PRODUCTION only (EP05). */
  production?: ProductionConfig | null;
  lookaheadMs: number;
  batchSize: number;
  leaseMs: number;
  materializeLimit: number;
  reconcileLimit: number;
  quotaSafetyReserve: number;
  quotaMaxAgeMs: number;
  /** LIFF id for deep links (https://liff.line.me/<id>/<path>); null → linkBase. */
  liffId: string | null;
  /** https origin used when no LIFF id is configured. */
  linkBase: string;
  /** https origin serving the Sally avatar; null → text-only header. */
  assetBaseUrl: string | null;
  retry: RetryPolicyOptions;
}

export const DEFAULT_ENGINE_CONFIG: Omit<
  EngineConfig,
  'workerId' | 'mode' | 'liveTest' | 'production'
> = {
  lookaheadMs: 26 * 3_600_000,
  batchSize: 20,
  leaseMs: 60_000,
  materializeLimit: 500,
  reconcileLimit: 500,
  quotaSafetyReserve: 0,
  quotaMaxAgeMs: 15 * 60_000,
  liffId: null,
  linkBase: 'https://flow.pdabliss.com',
  assetBaseUrl: null,
  retry: DEFAULT_RETRY_POLICY,
};

export interface EngineLog {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface EngineDeps {
  store: Store;
  clock: Clock;
  /** Omitted only by offline callers that supply a deterministic clock and provider double. */
  dispatchClock?: () => { earliest: Date; latest: Date } | null;
  allowGroupPush?: boolean;
  /** Real push client only in LIVE_TEST / PRODUCTION; null otherwise (DISABLED / DRY_RUN never send). */
  pusher: LinePusher | null;
  reader: LineMessagingReader | null;
  random?: () => number;
  log?: EngineLog;
}

export interface TickResult {
  control: ControlRow['state'];
  expired: number;
  recovered: number;
  materialized: number;
  reconciled: number;
  claimed: number;
  outcomes: Partial<Record<DeliveryStatus | 'released', number>>;
}

export const dedupeKey = (appointmentId: string, destinationId: string, fireAt: Date) =>
  new Uint8Array(
    createHash('sha256')
      .update(deliveryIdentity(appointmentId, destinationId, fireAt))
      .digest(),
  );

export function defaultControl(now: Date): ControlRow {
  return {
    id: CONTROL_ID,
    state: 'RUNNING',
    reason: null,
    changedByUserId: null,
    changedAt: null,
    quarantineBefore: null,
    version: 1,
    updatedAt: now,
  };
}

export async function readControl(store: Store, now: Date): Promise<ControlRow> {
  return (await store.getControl()) ?? (await store.ensureControl(defaultControl(now)));
}

/**
 * Automatic containment (circuit breaker or the FLOW monitor): sets the persistent control to
 * EMERGENCY_STOP with an audit entry. Never resumes; the Owner Console resume needs an explicit
 * review. False when it was already stopped (or the row kept changing).
 */
export async function setEmergencyStop(
  store: Store,
  now: Date,
  reason: string,
  kind: 'circuit-breaker' | 'monitor',
): Promise<boolean> {
  const label = kind === 'monitor' ? 'FLOW monitor' : 'Circuit breaker';
  for (let i = 0; i < 3; i++) {
    const c = await readControl(store, now);
    if (c.state === 'EMERGENCY_STOP') return false;
    const updated = await store.updateControl(c.version, {
      state: 'EMERGENCY_STOP',
      reason: `${label}: ${reason}`.slice(0, 200),
      changedByUserId: null,
      changedAt: now,
      updatedAt: now,
    });
    if (!updated) continue;
    await audit(store, {
      actorUserId: null,
      action: 'notification.control.emergency_stop',
      resourceType: 'notification_control',
      resourceId: updated.id,
      meta: { status: updated.state, kind, reason },
      at: now,
    });
    return true;
  }
  return false;
}

const silent: EngineLog = { info: () => undefined, warn: () => undefined };

export class NotificationEngine {
  private readonly log: EngineLog;
  private lastReconcile = 0;
  /** Set when this engine trips (or sees) a stop: the current batch dispatches nothing more. */
  private halted = false;
  private materializeCursor: { fireAt: Date; id: string } | undefined;
  lastProviderSuccessAt: Date | null = null;
  lastReconcileAt: Date | null = null;

  constructor(
    private readonly deps: EngineDeps,
    readonly config: EngineConfig,
  ) {
    this.log = deps.log ?? silent;
    if (config.mode === 'LIVE_TEST' && (!config.liveTest || !deps.pusher))
      throw new Error('LIVE_TEST requires an approved live-test configuration and a push client');
    if (config.mode === 'PRODUCTION' && (!config.production || !deps.pusher))
      throw new Error('PRODUCTION requires an approved production policy and a push client');
    if (config.mode === 'PRODUCTION' && deps.allowGroupPush)
      throw new Error('group delivery is not enabled for PRODUCTION');
    if (!this.sends && deps.pusher)
      throw new Error('A push client may only be supplied in LIVE_TEST or PRODUCTION mode');
  }

  /** True when this engine may reach LINE (LIVE_TEST canary or approved PRODUCTION). */
  get sends(): boolean {
    return this.config.mode === 'LIVE_TEST' || this.config.mode === 'PRODUCTION';
  }

  /** The active sending policy, shaped like a live-test session (one code path for both). */
  private policy(month: string | null): Omit<LiveTestConfig, 'allowList'> & {
    allowList: ReadonlySet<string> | null;
    production: boolean;
  } {
    const p = this.config.production;
    if (this.config.mode === 'PRODUCTION' && p)
      return {
        session: `${p.label}-${month ?? 'unknown'}`,
        cap: p.monthlyBudget,
        until: p.until,
        allowList: null,
        production: true,
      };
    return { ...(this.config.liveTest as LiveTestConfig), production: false };
  }

  /**
   * Circuit breaker (EP05 PRODUCTION): sets EMERGENCY_STOP, audited, never resumes. The Owner
   * Console resume requires an explicit review of an emergency stop.
   */
  async tripEmergencyStop(reason: string): Promise<boolean> {
    // Local fail-closed first: whatever happens to the database write, this engine stops now.
    this.halted = true;
    const tripped = await setEmergencyStop(this.store, this.now(), reason, 'circuit-breaker');
    if (tripped) this.log.warn({ reason }, 'circuit breaker: EMERGENCY_STOP');
    return tripped;
  }

  /**
   * Durable breaker evaluation (AUD-002). Counts come from delivery rows, so they survive tick
   * boundaries, restarts, other workers and approval label changes; the owner's last control
   * change (the reviewed resume) starts a new count. Returns the trip reason, if any.
   */
  async breakerReason(now = this.now()): Promise<string | null> {
    if (this.config.mode !== 'PRODUCTION') return null;
    const c = await readControl(this.store, now);
    if (c.state === 'EMERGENCY_STOP') return null;
    const resumedAt = c.changedAt ?? new Date(0);
    if (
      (await this.store.countSendOutcomes({ statuses: ['DELIVERY_UNCERTAIN'], since: resumedAt })) >
      0
    )
      return 'delivery state uncertain';
    const windowStart = new Date(now.getTime() - PRODUCTION_BREAKERS.failedWindowMs);
    const failed = await this.store.countSendOutcomes({
      statuses: ['FAILED'],
      since: windowStart > resumedAt ? windowStart : resumedAt,
    });
    return failed >= PRODUCTION_BREAKERS.failedTrip ? 'repeated delivery failures' : null;
  }

  /** Trips EMERGENCY_STOP when a durable breaker condition holds. True when sending must stop. */
  private async enforceBreakers(): Promise<boolean> {
    const reason = await this.breakerReason();
    if (!reason) return false;
    await this.tripEmergencyStop(reason);
    return true;
  }

  /**
   * AUD-003: PRODUCTION sends only to an ACTIVE member of the owner-approved cohort of this
   * approval label. Returns a refusal reason, or null when the recipient is a member.
   * Pre-check (before the quota reservation): plain reads. The send transaction instead passes
   * the membership row it locked together with the other authorization rows, BEFORE its first
   * consistent read (MariaDB snapshot rule: a later locking read of a row changed since the
   * snapshot fails with ER_CHECKREAD), so a concurrent owner removal is serialized: either it
   * commits first and the push is refused, or it waits until transport has been initiated.
   */
  private async cohortRefusal(
    store: Store,
    ctx: EligibleContext,
    locked?: { member: CohortMemberRow | null },
  ): Promise<'not-in-beta-cohort' | 'beta-cohort-over-limit' | null> {
    const p = this.config.production;
    if (!p || ctx.destination.kind !== 'PRIVATE_USER' || !ctx.recipient)
      return 'not-in-beta-cohort';
    const member = locked ? locked.member : await store.getCohortMember(p.label, ctx.recipient.id);
    if (!member || member.removedAt !== null || member.userId !== ctx.recipient.id)
      return 'not-in-beta-cohort';
    if ((await store.countActiveCohortMembers(p.label)) > PRODUCTION_LIMITS.maxCohort)
      return 'beta-cohort-over-limit';
    return null;
  }

  private get store() {
    return this.deps.store;
  }
  private now() {
    return this.deps.clock();
  }

  private dispatchBounds(now: Date) {
    return this.sends && this.deps.dispatchClock
      ? this.deps.dispatchClock()
      : { earliest: now, latest: now };
  }

  // ───────────────────────── tick

  async tick(
    opts: { forceReconcile?: boolean; stopping?: () => boolean } = {},
  ): Promise<TickResult> {
    const now = this.now();
    const control = await readControl(this.store, now);
    const outcomes: TickResult['outcomes'] = {};
    const bounds = this.dispatchBounds(now);
    if (!bounds)
      return {
        control: control.state,
        expired: 0,
        recovered: 0,
        materialized: 0,
        reconciled: 0,
        claimed: 0,
        outcomes,
      };
    const r: TickResult = {
      control: control.state,
      expired: await this.expire(bounds.earliest, control),
      recovered: await this.recoverLeases(bounds.earliest),
      materialized: await this.materialize(now),
      reconciled: 0,
      claimed: 0,
      outcomes,
    };
    if (opts.forceReconcile || now.getTime() - this.lastReconcile >= 5 * 60_000) {
      r.reconciled = await this.reconcile(now, control);
      this.lastReconcile = now.getTime();
      this.lastReconcileAt = now;
    }
    if (control.state !== 'RUNNING' || opts.stopping?.()) return r;
    this.halted = false;
    // Durable breakers first: uncertainty or failures recorded by an earlier tick, another worker
    // or a crashed process stop sending before anything new is claimed.
    if (await this.enforceBreakers()) {
      r.control = 'EMERGENCY_STOP';
      return r;
    }
    const claimBounds = this.dispatchBounds(this.now());
    if (
      !claimBounds ||
      (this.sends && !unambiguousQuotaMonth(claimBounds.earliest, claimBounds.latest))
    )
      return r;
    const claimed = await this.store.claimDeliveries({
      now: claimBounds.earliest,
      limit: this.config.batchSize,
      workerId: this.config.workerId,
      leaseUntil: new Date(now.getTime() + this.config.leaseMs),
    });
    r.claimed = claimed.length;
    const production = this.config.mode === 'PRODUCTION';
    let backoff = false;
    for (const d of claimed) {
      if (opts.stopping?.() || this.halted || backoff) {
        // Graceful shutdown, containment or provider back-off: hand unstarted claims back
        // immediately (they stay queued, keep their retry key and expire normally if held).
        await this.release(d);
        outcomes.released = (outcomes.released ?? 0) + 1;
        continue;
      }
      const s = await this.dispatch(d, opts.stopping);
      outcomes[s] = (outcomes[s] ?? 0) + 1;
      if (!production) continue;
      // AUD-002: contain at once. The first uncertain outcome or the failure threshold stops the
      // batch before any further provider request; a retryable provider error backs off.
      if (s === 'DELIVERY_UNCERTAIN') await this.tripEmergencyStop('delivery state uncertain');
      else if (s === 'FAILED') await this.enforceBreakers();
      else if (s === 'RETRY_PENDING') backoff = true;
    }
    if (production && !this.halted) await this.enforceBreakers();
    if (this.halted) r.control = 'EMERGENCY_STOP';
    return r;
  }

  /** Queued deliveries past their 10-minute window are never sent ("no catch-up"). */
  async expire(now: Date, control: ControlRow): Promise<number> {
    const rows = await this.store.listDeliveries({
      statuses: QUEUED,
      fireTo: new Date(now.getTime() - REMINDER_STALE_AFTER_MS - 1),
      limit: 500,
    });
    let n = 0;
    for (const d of rows) {
      if (d.expiresAt.getTime() >= now.getTime()) continue;
      const reason: DeliveryReason =
        control.state === 'PAUSED'
          ? 'delivery-paused'
          : control.state === 'EMERGENCY_STOP'
            ? 'emergency-stop'
            : 'stale';
      const ok = await this.store.updateDelivery(
        d.id,
        { statuses: QUEUED },
        {
          status: d.maybeSent ? 'DELIVERY_UNCERTAIN' : 'EXPIRED',
          reasonCode: reason,
          leaseOwner: null,
          leaseUntil: null,
          completedAt: now,
          updatedAt: now,
        },
      );
      if (ok) n += 1;
    }
    return n;
  }

  /** Crash recovery for leases that ran out (another worker died mid-claim or mid-send). */
  async recoverLeases(now: Date): Promise<number> {
    const rows = await this.store.listDeliveries({ statuses: ['CLAIMED', 'SENDING'], limit: 200 });
    let n = 0;
    for (const d of rows) {
      if (!d.leaseUntil || d.leaseUntil.getTime() > now.getTime()) continue;
      if (d.status === 'CLAIMED') {
        const ok = await this.store.updateDelivery(
          d.id,
          { statuses: ['CLAIMED'], leaseOwner: d.leaseOwner },
          {
            status: d.attempts === 0 ? 'PENDING' : 'RETRY_PENDING',
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: now,
          },
        );
        if (ok) n += 1;
        continue;
      }
      // SENDING: the request may have reached LINE. Charge it conservatively, then retry with
      // the same retry key while it is still timely; otherwise the outcome stays uncertain.
      const ok = await retryWriteConflict(this.store, async (tx) => {
        const m = await this.lockFor(tx, d, now);
        const current = await tx.getDelivery(d.id, true);
        if (
          !current ||
          current.status !== 'SENDING' ||
          current.leaseOwner !== d.leaseOwner ||
          !current.leaseUntil ||
          current.leaseUntil > now
        )
          return false;
        const invalidated = INVALIDATED_DURING_SEND.has(current.reasonCode ?? '');
        const retryable = !invalidated && canRetryInMonth(d, now);
        const row = await tx.updateDelivery(
          d.id,
          { statuses: ['SENDING'], leaseOwner: d.leaseOwner },
          {
            status: retryable ? 'RETRY_PENDING' : 'DELIVERY_UNCERTAIN',
            maybeSent: true,
            reasonCode: invalidated ? current.reasonCode : 'lease-expired',
            nextAttemptAt: now,
            leaseOwner: null,
            leaseUntil: null,
            reservedCost: 0,
            updatedAt: now,
            ...(retryable ? {} : { completedAt: now }),
          },
        );
        if (!row) return false;
        await this.settleQuota(tx, d, d.maybeSent ? 'not-sent' : 'maybe-sent', now, m);
        return true;
      });
      if (ok) n += 1;
    }
    return n;
  }

  /** One delivery per (SCHEDULED rule instant × destination) inside the lookahead window. */
  async materialize(now: Date): Promise<number> {
    const fireFrom = new Date(now.getTime() - REMINDER_STALE_AFTER_MS);
    const fireTo = new Date(now.getTime() + this.config.lookaheadMs);
    let inserted = 0;
    let after = this.materializeCursor;
    if (after && (after.fireAt < fireFrom || after.fireAt > fireTo)) after = undefined;
    for (let page = 0; page < 20; page++) {
      const due = await this.store.listDueReminders({
        fireFrom,
        fireTo,
        limit: this.config.materializeLimit,
        ...(after ? { after } : {}),
      });
      const rows: DeliveryRow[] = [];
      for (const { rule, appointment: a, destinations } of due) {
        const fireAt = rule.fireAt as Date;
        for (const link of destinations)
          rows.push({
            id: randomUUID(),
            dedupeKey: dedupeKey(a.id, link.destinationId, fireAt),
            appointmentId: a.id,
            workspaceId: a.workspaceId,
            ruleId: rule.id,
            ruleKind: rule.kind,
            offsetMinutes: rule.offsetMinutes,
            dayOffset: rule.dayOffset,
            localTime: rule.localTime,
            destinationId: link.destinationId,
            // Placeholder; corrected from the destination row on first evaluation.
            destinationKind: 'PRIVATE_USER',
            fireAt,
            expiresAt: new Date(fireAt.getTime() + REMINDER_STALE_AFTER_MS),
            appointmentVersion: a.version,
            status: 'PENDING',
            attempts: 0,
            nextAttemptAt: fireAt,
            leaseOwner: null,
            leaseUntil: null,
            retryKey: randomUUID(),
            maybeSent: false,
            estimatedCost: null,
            reservedCost: 0,
            quotaMonth: null,
            mode: null,
            liveSession: null,
            templateId: null,
            reasonCode: null,
            httpStatus: null,
            providerRequestId: null,
            createdAt: now,
            updatedAt: now,
            firstAttemptAt: null,
            acceptedAt: null,
            completedAt: null,
          });
      }
      if (rows.length) {
        const kinds = new Map(
          (
            await this.store.listDestinations({
              ids: [...new Set(rows.map((x) => x.destinationId))],
              limit: 500,
            })
          ).map((x) => [x.id, x.kind]),
        );
        for (const x of rows) x.destinationKind = kinds.get(x.destinationId) ?? 'PRIVATE_USER';
        inserted += await this.store.insertDeliveries(rows);
        inserted += await reviveDeliveries(this.store, rows, now);
      }
      if (due.length < this.config.materializeLimit) {
        after = undefined;
        break;
      }
      const last = due[due.length - 1] as (typeof due)[number];
      after = { fireAt: last.rule.fireAt as Date, id: last.rule.id };
    }
    this.materializeCursor = after;
    return inserted;
  }

  /** Re-evaluates queued deliveries so cancellations, payments and revocations show promptly. */
  async reconcile(now: Date, control: ControlRow): Promise<number> {
    const rows = await this.store.listDeliveries({
      statuses: QUEUED,
      limit: this.config.reconcileLimit,
    });
    const cache = new EvalCache();
    let n = 0;
    for (const d of rows) {
      const ev = await evaluateDelivery(this.store, d, now, control, {
        ignoreTiming: true,
        cache,
      });
      if (ev.eligible) continue;
      const ok = await this.store.updateDelivery(
        d.id,
        { statuses: QUEUED },
        {
          status: d.maybeSent ? 'DELIVERY_UNCERTAIN' : ev.status,
          reasonCode: ev.reason,
          completedAt: now,
          updatedAt: now,
        },
      );
      if (ok) n += 1;
    }
    return n;
  }

  private async release(d: DeliveryRow): Promise<void> {
    await this.store.updateDelivery(
      d.id,
      { statuses: ['CLAIMED'], leaseOwner: this.config.workerId },
      {
        status: d.attempts === 0 ? 'PENDING' : 'RETRY_PENDING',
        leaseOwner: null,
        leaseUntil: null,
        updatedAt: this.now(),
      },
    );
  }

  private async finish(
    d: DeliveryRow,
    from: DeliveryStatus[],
    status: DeliveryStatus,
    patch: DeliveryPatch,
  ): Promise<DeliveryStatus> {
    const now = this.now();
    await this.store.updateDelivery(
      d.id,
      { statuses: from, leaseOwner: this.config.workerId },
      {
        status,
        leaseOwner: null,
        leaseUntil: null,
        updatedAt: now,
        ...(status === 'RETRY_PENDING' ? {} : { completedAt: now }),
        ...patch,
      },
    );
    return status;
  }

  // ───────────────────────── dispatch

  async dispatch(d: DeliveryRow, stopping?: () => boolean): Promise<DeliveryStatus | 'released'> {
    const now = this.now();
    const control = await readControl(this.store, now);
    const bounds = this.dispatchBounds(now);
    if (control.state !== 'RUNNING' || !bounds || stopping?.() || this.halted) {
      await this.release(d);
      return 'released';
    }
    const ev = await evaluateDelivery(this.store, d, bounds.earliest, control);
    if (!ev.eligible) {
      if (ev.reason === 'not-due') {
        await this.release(d);
        return 'released';
      }
      return this.finish(d, ['CLAIMED'], d.maybeSent ? 'DELIVERY_UNCERTAIN' : ev.status, {
        reasonCode: ev.reason,
      });
    }
    const { ctx } = ev;
    const kindFix = { destinationKind: ctx.destination.kind, templateId: ctx.template };
    if (d.maybeSent && d.appointmentVersion !== ctx.bundle.appointment.version)
      return this.finish(d, ['CLAIMED'], 'DELIVERY_UNCERTAIN', {
        ...kindFix,
        reasonCode: 'superseded',
      });
    const built = this.buildMessage(ctx, d.firstAttemptAt ?? now);
    if (!built.ok)
      return this.finish(d, ['CLAIMED'], 'FAILED', { ...kindFix, reasonCode: 'template-invalid' });

    // Outbound mode gate (fail closed).
    if (this.config.mode === 'DISABLED')
      return this.finish(d, ['CLAIMED'], 'SUPPRESSED', {
        ...kindFix,
        reasonCode: 'outbound-disabled',
        mode: 'DISABLED',
      });
    if (this.config.mode === 'DRY_RUN') {
      const cost = ctx.destination.kind === 'PRIVATE_USER' ? 1 : ctx.destination.audienceSize;
      return this.finish(d, ['CLAIMED'], 'SUPPRESSED', {
        ...kindFix,
        reasonCode: 'dry-run',
        mode: 'DRY_RUN',
        estimatedCost: cost,
      });
    }
    const mode = this.config.mode;
    const live = this.policy(null);
    // A row that may already have reached LINE stays DELIVERY_UNCERTAIN whatever stops it now.
    const notSent: DeliveryStatus = d.maybeSent ? 'DELIVERY_UNCERTAIN' : 'SUPPRESSED';
    if (live.allowList && !live.allowList.has(ctx.destination.id))
      return this.finish(d, ['CLAIMED'], notSent, {
        ...kindFix,
        reasonCode: 'not-in-allow-list',
        mode,
      });
    if (bounds.latest >= live.until)
      return this.finish(d, ['CLAIMED'], notSent, {
        ...kindFix,
        reasonCode: live.production ? 'production-window-closed' : 'live-test-window-closed',
        mode,
      });

    // Billable recipients: 1 for a private chat; a group is counted per member (fresh read).
    let cost: number | null = 1;
    if (ctx.destination.kind === 'GROUP') {
      if (this.deps.allowGroupPush === false || live.production)
        return this.finish(d, ['CLAIMED'], notSent, {
          ...kindFix,
          reasonCode: 'group-not-enabled',
          mode,
        });
      cost = null;
      try {
        cost =
          (await this.deps.reader?.getGroupMemberCount?.(ctx.destination.lineTargetId)) ?? null;
      } catch {
        cost = null;
      }
      if (cost !== null)
        await this.store.updateDestination(ctx.destination.id, { audienceSize: cost }, now);
    }
    if (cost === null || cost < 1)
      return this.finish(d, ['CLAIMED'], 'QUOTA_BLOCKED', {
        ...kindFix,
        reasonCode: 'group-cost-unknown',
        mode,
      });
    if (live.production) {
      const refusal = await this.cohortRefusal(this.store, ctx);
      if (refusal) {
        const status = await this.finish(d, ['CLAIMED'], notSent, {
          ...kindFix,
          reasonCode: refusal,
          mode,
        });
        if (refusal === 'beta-cohort-over-limit')
          await this.tripEmergencyStop('beta cohort exceeds the approved size');
        return status;
      }
    }

    // Reserve quota and move to SENDING atomically (month row lock serializes all workers).
    const month = unambiguousQuotaMonth(bounds.earliest, bounds.latest);
    if (d.firstAttemptAt && !canRetryInMonth(d, bounds.earliest, bounds.latest))
      return this.finish(d, ['CLAIMED'], d.maybeSent ? 'DELIVERY_UNCERTAIN' : 'EXPIRED', {
        ...kindFix,
        reasonCode: 'retry-key-expired',
      });
    if (!month) {
      await this.release(d);
      return 'released';
    }
    const session = this.policy(month).session;
    const safetyReserve = Math.max(
      this.config.quotaSafetyReserve,
      this.config.production?.safetyReserve ?? 0,
    );
    if (d.maybeSent && cost !== d.estimatedCost)
      return this.finish(d, ['CLAIMED'], 'DELIVERY_UNCERTAIN', {
        ...kindFix,
        reasonCode: 'group-cost-changed',
      });
    const reservationCost = d.maybeSent ? 0 : cost;
    const reservation = await retryWriteConflict(this.store, async (tx) => {
      const gate = await tx.getControl(true);
      if (gate?.state !== 'RUNNING' || gate.version !== control.version)
        return { ok: false as const, reason: 'control-changed' as const };
      const m = await tx.lockQuotaMonth(month, now);
      const p = this.config.production;
      if (live.production && p) {
        // AUD-001: one label-independent monthly count — FLOW's ledger for this quota month
        // (every commitment, uncertain ones included, plus in-flight reservations), under the
        // row lock that serializes every worker. A possibly-sent retry adds nothing new.
        if (m.committedTotal + m.reserved + reservationCost > p.monthlyBudget)
          return { ok: false as const, reason: 'production-budget-reached' as const };
      } else {
        const used = await tx.sumLiveSessionCost(
          session,
          live.countEveryAttempt ? [...DELIVERY_STATUSES] : LIVE_COUNTED,
          d.id,
        );
        if (used + (cost as number) > live.cap)
          return { ok: false as const, reason: 'live-test-cap-reached' as const };
      }
      if (live.production && p) {
        const hour = await tx.sumDeliveryCost({
          statuses: RATE_COUNTED,
          since: new Date(now.getTime() - 3_600_000),
        });
        const day = await tx.sumDeliveryCost({
          statuses: RATE_COUNTED,
          since: new Date(now.getTime() - 24 * 3_600_000),
        });
        if (
          hour.cost + (cost as number) > p.hourlyLimit ||
          day.cost + (cost as number) > p.dailyLimit
        )
          return { ok: false as const, reason: 'production-rate-limit' as const };
      }
      const q = decideQuota(
        {
          ...m,
          committedSinceRead: Math.max(m.committedSinceRead, m.committedTotal),
        },
        reservationCost,
        now,
        {
          maxAgeMs: this.config.quotaMaxAgeMs,
          safetyReserve,
        },
      );
      if (!q.ok) return { ok: false as const, reason: q.reason };
      const row = await tx.updateDelivery(
        d.id,
        { statuses: ['CLAIMED'], leaseOwner: this.config.workerId },
        {
          ...kindFix,
          status: 'SENDING',
          attempts: d.attempts + 1,
          appointmentVersion: ctx.bundle.appointment.version,
          firstAttemptAt: d.firstAttemptAt ?? now,
          leaseUntil: new Date(now.getTime() + this.config.leaseMs),
          estimatedCost: cost,
          reservedCost: reservationCost,
          quotaMonth: month,
          mode,
          liveSession: session,
          updatedAt: now,
        },
      );
      if (!row) return { ok: false as const, reason: 'lost-lease' as const };
      await tx.updateQuotaMonth(month, { reserved: m.reserved + reservationCost, updatedAt: now });
      return { ok: true as const, row };
    });
    if (!reservation.ok) {
      if (reservation.reason === 'lost-lease') return 'released';
      if (reservation.reason === 'control-changed') {
        await this.release(d);
        return 'released';
      }
      if (reservation.reason === 'production-rate-limit')
        await this.tripEmergencyStop('hourly or daily sending limit reached');
      const status: DeliveryStatus =
        reservation.reason === 'live-test-cap-reached' ||
        reservation.reason === 'production-rate-limit'
          ? 'SUPPRESSED'
          : 'QUOTA_BLOCKED';
      return this.finish(d, ['CLAIMED'], d.maybeSent ? 'DELIVERY_UNCERTAIN' : status, {
        ...kindFix,
        reasonCode: reservation.reason,
        mode,
        estimatedCost: cost,
      });
    }
    const sending = reservation.row;

    // Hold authorization rows through transport initiation. Await the network only after
    // releasing the database locks, so an in-flight provider request can finish independently.
    let push: Promise<PushOutcome> | undefined;
    let eligibilityFailure: { status: DeliveryStatus; reason: string } | undefined;
    try {
      await this.store.transaction(async (tx) => {
        const latestControl = await tx.getControl(true);
        if (
          !latestControl ||
          latestControl.state !== 'RUNNING' ||
          latestControl.version !== control.version
        )
          return;
        const users = new Set([ctx.bundle.appointment.createdByUserId]);
        if (ctx.recipient) users.add(ctx.recipient.id);
        for (const id of [...users].sort()) await tx.getUser(id, true);
        // AUD-003: lock the recipient's cohort membership with the other authorization rows.
        const cohortLock =
          live.production && this.config.production && ctx.recipient
            ? {
                member: await tx.getCohortMember(
                  this.config.production.label,
                  ctx.recipient.id,
                  true,
                ),
              }
            : undefined;
        const ledger = await tx.lockQuotaMonth(month, this.now());
        await tx.lockDeliveryContext(d.appointmentId, ctx.workspace.id, d.destinationId);
        const current = await tx.getDelivery(d.id, true);
        if (current?.status !== 'SENDING' || current.leaseOwner !== this.config.workerId) return;
        if (INVALIDATED_DURING_SEND.has(current.reasonCode ?? '')) {
          eligibilityFailure = { status: 'SUPPRESSED', reason: current.reasonCode as string };
          return;
        }
        const checkAt = this.dispatchBounds(this.now());
        if (!checkAt) return;
        const latest = await evaluateDelivery(tx, d, checkAt.earliest, latestControl);
        if (!latest.eligible) {
          if (latest.reason !== 'not-due')
            eligibilityFailure = { status: latest.status, reason: latest.reason };
          return;
        }
        if (
          latest.ctx.creatorAuthzVersion !== ctx.creatorAuthzVersion ||
          latest.ctx.recipient?.authzVersion !== ctx.recipient?.authzVersion
        ) {
          eligibilityFailure = { status: 'SUPPRESSED', reason: 'authorization-changed' };
          return;
        }
        if (live.production) {
          // Cohort membership under its row lock, immediately before transport (AUD-003).
          const refusal = await this.cohortRefusal(tx, latest.ctx, cohortLock ?? { member: null });
          if (refusal) {
            eligibilityFailure = { status: 'SUPPRESSED', reason: refusal };
            return;
          }
        }
        const final = this.dispatchBounds(this.now());
        if (
          final &&
          !decideQuota(
            {
              ...ledger,
              reserved: Math.max(0, ledger.reserved - sending.reservedCost),
              committedSinceRead: Math.max(ledger.committedSinceRead, ledger.committedTotal),
            },
            sending.reservedCost,
            final.latest,
            {
              maxAgeMs: this.config.quotaMaxAgeMs,
              safetyReserve,
            },
          ).ok
        )
          return;
        if (
          !final ||
          stopping?.() ||
          !current.leaseUntil ||
          current.leaseUntil <= final.latest ||
          final.earliest < d.fireAt ||
          final.latest >= d.expiresAt ||
          final.latest >= live.until ||
          unambiguousQuotaMonth(final.earliest, new Date(+final.latest + MAX_PUSH_TIMEOUT_MS)) !==
            month ||
          (d.firstAttemptAt !== null && !canRetryInMonth(d, final.earliest, final.latest)) ||
          latest.ctx.bundle.appointment.version !== ctx.bundle.appointment.version ||
          latest.ctx.policy !== ctx.policy ||
          latest.ctx.destination.lineTargetId !== ctx.destination.lineTargetId
        )
          return;
        push = this.send(ctx, built.message, d.retryKey);
      });
    } catch (error) {
      // A failed transaction cannot justify sending again once transport has been initiated.
      if (!push) throw error;
    }
    if (!push) {
      if (eligibilityFailure?.reason === 'beta-cohort-over-limit')
        await this.tripEmergencyStop('beta cohort exceeds the approved size');
      return retryWriteConflict(this.store, async (tx) => {
        const m = await this.lockFor(tx, sending, this.now());
        const current = await tx.getDelivery(d.id, true);
        if (!current || current.status !== 'SENDING' || current.leaseOwner !== this.config.workerId)
          return 'released';
        const failure = INVALIDATED_DURING_SEND.has(current.reasonCode ?? '')
          ? { status: 'SUPPRESSED' as const, reason: current.reasonCode }
          : eligibilityFailure;
        const status = failure
          ? d.maybeSent
            ? 'DELIVERY_UNCERTAIN'
            : failure.status
          : d.attempts === 0
            ? 'PENDING'
            : 'RETRY_PENDING';
        const back = await tx.updateDelivery(
          d.id,
          { statuses: ['SENDING'], leaseOwner: this.config.workerId },
          {
            status,
            attempts: d.attempts,
            firstAttemptAt: d.firstAttemptAt,
            reservedCost: 0,
            estimatedCost: d.estimatedCost,
            quotaMonth: d.quotaMonth,
            liveSession: d.liveSession,
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: this.now(),
            ...(failure ? { reasonCode: failure.reason, completedAt: this.now() } : {}),
          },
        );
        if (back) await this.settleQuota(tx, sending, 'not-sent', this.now(), m);
        return failure && back ? status : 'released';
      });
    }
    return this.record(sending, await push);
  }

  private async send(
    ctx: EligibleContext,
    message: unknown,
    retryKey: string,
  ): Promise<PushOutcome> {
    try {
      return await (this.deps.pusher as LinePusher).push({
        to: ctx.destination.lineTargetId,
        messages: [message],
        retryKey,
      });
    } catch {
      return {
        kind: 'retryable',
        status: null,
        reason: 'provider-network',
        sent: true,
        retryAfterMs: null,
      };
    }
  }

  private async record(d: DeliveryRow, outcome: PushOutcome): Promise<DeliveryStatus> {
    const now = this.now();
    const from: DeliveryStatus[] = ['SENDING'];
    return retryWriteConflict(this.store, async (tx) => {
      const m = await this.lockFor(tx, d, now);
      const current = await tx.getDelivery(d.id, true);
      if (!current || current.status !== 'SENDING' || current.leaseOwner !== this.config.workerId)
        return current?.status ?? 'DELIVERY_UNCERTAIN';
      const invalidated = INVALIDATED_DURING_SEND.has(current.reasonCode ?? '');
      const apply = async (status: DeliveryStatus, patch: DeliveryPatch, quota: Settle) => {
        const row = await tx.updateDelivery(
          d.id,
          { statuses: from, leaseOwner: this.config.workerId },
          {
            status,
            leaseOwner: null,
            leaseUntil: null,
            reservedCost: 0,
            updatedAt: now,
            ...(status === 'RETRY_PENDING' ? {} : { completedAt: now }),
            ...patch,
          },
        );
        // Lost lease (recovered by another worker): it already settled the reservation.
        if (row) await this.settleQuota(tx, d, quota, now, m);
        return status;
      };
      if (outcome.kind === 'accepted') {
        this.lastProviderSuccessAt = now;
        return apply(
          'ACCEPTED',
          {
            acceptedAt: now,
            httpStatus: outcome.duplicate ? 409 : 200,
            providerRequestId: outcome.requestId?.slice(0, 64) ?? null,
            reasonCode: null,
          },
          d.maybeSent ? 'not-sent' : 'accepted',
        );
      }
      if (outcome.kind === 'rejected') {
        if (outcome.reason === 'provider-monthly-limit' && m)
          await tx.updateQuotaMonth(m.month, { exhaustedAt: now, updatedAt: now });
        return apply(
          d.maybeSent
            ? 'DELIVERY_UNCERTAIN'
            : outcome.reason === 'provider-monthly-limit'
              ? 'QUOTA_BLOCKED'
              : 'FAILED',
          { httpStatus: outcome.status || null, reasonCode: outcome.reason },
          'not-sent',
        );
      }
      const maybeSent = d.maybeSent || outcome.sent;
      const deadline = new Date(
        Math.min(
          d.expiresAt.getTime(),
          (d.firstAttemptAt ?? now).getTime() + RETRY_KEY_VALIDITY_MS,
        ),
      );
      const next = nextRetryAt(
        d.attempts,
        now,
        deadline,
        this.config.retry,
        outcome.retryAfterMs,
        this.deps.random,
      );
      const settle: Settle = outcome.sent && !d.maybeSent ? 'maybe-sent' : 'not-sent';
      if (!invalidated && next && canRetryInMonth(d, now, next))
        return apply(
          'RETRY_PENDING',
          {
            nextAttemptAt: next,
            maybeSent,
            httpStatus: outcome.status,
            reasonCode: outcome.reason,
          },
          settle,
        );
      return apply(
        maybeSent ? 'DELIVERY_UNCERTAIN' : 'FAILED',
        {
          maybeSent,
          httpStatus: outcome.status,
          reasonCode: invalidated ? current.reasonCode : outcome.reason,
        },
        settle,
      );
    });
  }

  /**
   * Quota ledger settlement for a reservation made when the row entered SENDING.
   *  accepted   → reservation becomes a commit
   *  maybe-sent → commit conservatively (it may have been counted by LINE); never charged twice
   *  not-sent   → reservation released
   */
  /** Must run as the FIRST statement of a transaction that later settles (MariaDB snapshot rule). */
  private async lockFor(tx: Store, d: DeliveryRow, now: Date): Promise<QuotaMonthRow | null> {
    return d.quotaMonth ? tx.lockQuotaMonth(d.quotaMonth, now) : null;
  }

  private async settleQuota(
    tx: Store,
    d: DeliveryRow,
    how: Settle,
    now: Date,
    m: QuotaMonthRow | null,
  ): Promise<void> {
    if (!d.quotaMonth || d.reservedCost <= 0 || !m) return;
    const commit = how === 'not-sent' ? 0 : d.reservedCost;
    await tx.updateQuotaMonth(d.quotaMonth, {
      reserved: Math.max(0, m.reserved - d.reservedCost),
      committedSinceRead: m.committedSinceRead + commit,
      committedTotal: m.committedTotal + commit,
      updatedAt: now,
    });
  }

  // ───────────────────────── message

  buildMessage(
    ctx: EligibleContext,
    now: Date,
  ): { ok: true; message: unknown } | { ok: false; issues: string[] } {
    const a = ctx.bundle.appointment;
    const start = a.startAt ?? zonedLocalToUtc(a.startDate, '08:00', a.timeZone);
    const full = ctx.policy === 'FULL';
    const path =
      full && ctx.destination.kind === 'PRIVATE_USER' ? `/appointments/${a.id}` : '/today';
    const detailUri = this.config.liffId
      ? `https://liff.line.me/${this.config.liffId}${path}`
      : `${this.config.linkBase.replace(/\/$/, '')}${path}`;
    if (!/^https:\/\//.test(detailUri)) return { ok: false, issues: ['link must be https'] };
    const message = buildSallyMessage({
      template: ctx.template,
      policy: ctx.policy,
      kind: a.kind,
      category: a.category,
      title: a.title,
      allDay: a.allDay,
      localDate: a.startDate,
      start,
      timeZone: a.timeZone,
      location: full ? a.location : null,
      workspaceLabel: full && ctx.workspace.kind !== 'PERSONAL' ? ctx.workspace.name : null,
      amount: full && a.kind === 'BILL' ? a.amount : null,
      dayOffset: ctx.rule.dayOffset,
      now,
      detailUri,
      // EP05: Sally's images are served by the FLOW web app itself; without a dedicated asset
      // origin the https link origin is used (LINE fetches images over https only).
      assetBaseUrl:
        this.config.assetBaseUrl ??
        (this.config.linkBase.startsWith('https://') ? this.config.linkBase : null),
      audience: ctx.destination.kind === 'GROUP' ? 'group' : 'private',
    });
    const issues = validateSallyMessage(message);
    return issues.length ? { ok: false, issues } : { ok: true, message };
  }

  // ───────────────────────── quota provider refresh

  /** Reads LINE quota + consumption and stores them in the month ledger (no message is sent). */
  async refreshQuota(): Promise<'ok' | 'unavailable'> {
    const reader = this.deps.reader;
    if (!reader) return 'unavailable';
    const now = this.now();
    const month = unambiguousQuotaMonth(now, now);
    if (!month) return 'unavailable';
    let quota;
    let usage;
    try {
      [quota, usage] = await Promise.all([reader.getQuota(), reader.getConsumption()]);
    } catch {
      return 'unavailable';
    }
    if (unambiguousQuotaMonth(now, this.now()) !== month) return 'unavailable';
    if (!Number.isSafeInteger(usage.totalUsage) || usage.totalUsage < 0) return 'unavailable';
    const refreshed = await retryWriteConflict(this.store, async (tx) => {
      const m = await tx.lockQuotaMonth(month, now);
      if (unambiguousQuotaMonth(now, this.now()) !== month) return false;
      if (m.providerReadAt && m.providerReadAt > now) return true;
      // Provider reports are approximate and aggregate other sends. Keep the high-water
      // reading and every local commitment until rollover. A delta cannot prove attribution.
      const limit = quota.type === 'limited' ? (quota.value ?? 0) : null;
      const used = Math.max(m.providerUsed ?? 0, usage.totalUsage);
      await tx.updateQuotaMonth(month, {
        providerType: quota.type,
        providerLimit: limit,
        providerUsed: used,
        providerReadAt: now,
        committedSinceRead: Math.max(m.committedSinceRead, m.committedTotal),
        exhaustedAt: m.exhaustedAt ?? (limit !== null && used >= limit ? now : null),
        updatedAt: now,
      });
      return true;
    });
    if (!refreshed) return 'unavailable';
    this.lastProviderSuccessAt = now;
    return 'ok';
  }

  // ───────────────────────── dry-run plan (read-only)

  async plan(windowMs: number, scope?: AppointmentViewScope): Promise<PlanEntry[]> {
    const now = this.now();
    const control = await readControl(this.store, now);
    const due = await this.store.listDueReminders({
      ...(scope ? { scope } : {}),
      fireFrom: now,
      fireTo: new Date(now.getTime() + windowMs),
      limit: 500,
    });
    const cache = new EvalCache();
    const out: PlanEntry[] = [];
    for (const { rule, appointment, destinations } of due)
      for (const link of destinations) {
        const ev = await evaluateDelivery(
          this.store,
          {
            appointmentId: appointment.id,
            destinationId: link.destinationId,
            fireAt: rule.fireAt as Date,
          },
          now,
          control,
          { ignoreTiming: true, cache },
        );
        const dest = ev.eligible
          ? ev.ctx.destination
          : await cache.get(`d:${link.destinationId}`, () =>
              this.store.getDestination(link.destinationId),
            );
        out.push({
          appointmentId: appointment.id,
          fireAt: rule.fireAt as Date,
          destinationKind: dest?.kind ?? 'PRIVATE_USER',
          template: ev.eligible ? ev.ctx.template : null,
          eligible: ev.eligible,
          reason: ev.eligible ? null : ev.reason,
          estimatedCost: dest?.kind === 'GROUP' ? dest.audienceSize : 1,
        });
      }
    return out;
  }
}

type Settle = 'accepted' | 'maybe-sent' | 'not-sent';

export interface PlanEntry {
  appointmentId: string;
  fireAt: Date;
  destinationKind: 'PRIVATE_USER' | 'GROUP';
  template: SallyTemplateId | null;
  eligible: boolean;
  reason: DeliveryReason | null;
  estimatedCost: number | null;
}

export { terminalFor };
