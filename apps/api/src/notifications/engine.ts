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
  type DeliveryReason,
  deliveryIdentity,
  nextRetryAt,
  type OutboundMode,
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
  ControlRow,
  DeliveryPatch,
  DeliveryRow,
  DeliveryStatus,
  QuotaMonthRow,
  Store,
} from '../store/types.js';
import { retryWriteConflict } from '../domain/transaction.js';
import { type EligibleContext, EvalCache, evaluateDelivery, terminalFor } from './evaluate.js';
import { reviveDeliveries } from './reconcile.js';

export const CONTROL_ID = 'global';
const QUEUED: DeliveryStatus[] = ['PENDING', 'RETRY_PENDING'];
/** Statuses whose cost counts against a live-test cap (conservative). */
const LIVE_COUNTED: DeliveryStatus[] = [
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
}

export interface EngineConfig {
  workerId: string;
  mode: OutboundMode;
  liveTest: LiveTestConfig | null;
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

export const DEFAULT_ENGINE_CONFIG: Omit<EngineConfig, 'workerId' | 'mode' | 'liveTest'> = {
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
  /** Real push client only in LIVE_TEST; null otherwise (DISABLED / DRY_RUN never send). */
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

const silent: EngineLog = { info: () => undefined, warn: () => undefined };

export class NotificationEngine {
  private readonly log: EngineLog;
  private lastReconcile = 0;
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
    if (config.mode !== 'LIVE_TEST' && deps.pusher)
      throw new Error('A push client may only be supplied in LIVE_TEST mode');
    if (config.mode === 'PRODUCTION')
      throw new Error('PRODUCTION sending is not enabled in EP03 (activation belongs to EP05)');
  }

  private get store() {
    return this.deps.store;
  }
  private now() {
    return this.deps.clock();
  }

  private dispatchBounds(now: Date) {
    return this.config.mode === 'LIVE_TEST' && this.deps.dispatchClock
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
    const claimBounds = this.dispatchBounds(this.now());
    if (!claimBounds) return r;
    const claimed = await this.store.claimDeliveries({
      now: claimBounds.earliest,
      limit: this.config.batchSize,
      workerId: this.config.workerId,
      leaseUntil: new Date(now.getTime() + this.config.leaseMs),
    });
    r.claimed = claimed.length;
    for (const d of claimed) {
      if (opts.stopping?.()) {
        // Graceful shutdown: hand unstarted claims back immediately.
        await this.release(d);
        outcomes.released = (outcomes.released ?? 0) + 1;
        continue;
      }
      const s = await this.dispatch(d, opts.stopping);
      outcomes[s] = (outcomes[s] ?? 0) + 1;
    }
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
      const retryable =
        now.getTime() < d.expiresAt.getTime() &&
        now.getTime() - (d.firstAttemptAt ?? now).getTime() < RETRY_KEY_VALIDITY_MS;
      const ok = await retryWriteConflict(this.store, async (tx) => {
        const m = await this.lockFor(tx, d, now);
        const row = await tx.updateDelivery(
          d.id,
          { statuses: ['SENDING'], leaseOwner: d.leaseOwner },
          {
            status: retryable ? 'RETRY_PENDING' : 'DELIVERY_UNCERTAIN',
            maybeSent: true,
            reasonCode: 'lease-expired',
            nextAttemptAt: now,
            leaseOwner: null,
            leaseUntil: null,
            reservedCost: 0,
            updatedAt: now,
            ...(retryable ? {} : { completedAt: now }),
          },
        );
        if (!row) return false;
        await this.settleQuota(tx, d, 'maybe-sent', now, m);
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
    if (control.state !== 'RUNNING' || !bounds || stopping?.()) {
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
    const live = this.config.liveTest as LiveTestConfig;
    if (!live.allowList.has(ctx.destination.id))
      return this.finish(d, ['CLAIMED'], 'SUPPRESSED', {
        ...kindFix,
        reasonCode: 'not-in-allow-list',
        mode: 'LIVE_TEST',
      });
    if (bounds.latest >= live.until)
      return this.finish(d, ['CLAIMED'], 'SUPPRESSED', {
        ...kindFix,
        reasonCode: 'live-test-window-closed',
        mode: 'LIVE_TEST',
      });

    // Billable recipients: 1 for a private chat; a group is counted per member (fresh read).
    let cost: number | null = 1;
    if (ctx.destination.kind === 'GROUP') {
      if (this.deps.allowGroupPush === false)
        return this.finish(d, ['CLAIMED'], 'SUPPRESSED', {
          ...kindFix,
          reasonCode: 'group-not-enabled',
          mode: 'LIVE_TEST',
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
        mode: 'LIVE_TEST',
      });

    // Reserve quota and move to SENDING atomically (month row lock serializes all workers).
    const month = quotaMonthKey(now);
    if (quotaMonthKey(bounds.earliest) !== month || quotaMonthKey(bounds.latest) !== month) {
      await this.release(d);
      return 'released';
    }
    const reservation = await retryWriteConflict(this.store, async (tx) => {
      const gate = await tx.getControl(true);
      if (gate?.state !== 'RUNNING' || gate.version !== control.version)
        return { ok: false as const, reason: 'control-changed' as const };
      const m = await tx.lockQuotaMonth(month, now);
      const used = await tx.sumLiveSessionCost(live.session, LIVE_COUNTED);
      if (used + (cost as number) > live.cap)
        return { ok: false as const, reason: 'live-test-cap-reached' as const };
      const q = decideQuota(m, cost as number, now, {
        maxAgeMs: this.config.quotaMaxAgeMs,
        safetyReserve: this.config.quotaSafetyReserve,
      });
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
          reservedCost: cost as number,
          quotaMonth: month,
          mode: 'LIVE_TEST',
          liveSession: live.session,
          updatedAt: now,
        },
      );
      if (!row) return { ok: false as const, reason: 'lost-lease' as const };
      await tx.updateQuotaMonth(month, { reserved: m.reserved + (cost as number), updatedAt: now });
      return { ok: true as const, row };
    });
    if (!reservation.ok) {
      if (reservation.reason === 'lost-lease') return 'released';
      if (reservation.reason === 'control-changed') {
        await this.release(d);
        return 'released';
      }
      const status: DeliveryStatus =
        reservation.reason === 'live-test-cap-reached' ? 'SUPPRESSED' : 'QUOTA_BLOCKED';
      return this.finish(d, ['CLAIMED'], d.maybeSent ? 'DELIVERY_UNCERTAIN' : status, {
        ...kindFix,
        reasonCode: reservation.reason,
        mode: 'LIVE_TEST',
        estimatedCost: cost,
      });
    }
    const sending = reservation.row;

    // Recheck after provider reads and quota reservation, which can both block.
    const finalControl = await readControl(this.store, this.now());
    const latestEligibility = await evaluateDelivery(this.store, d, this.now(), finalControl);
    const current = await this.store.getDelivery(d.id);
    const latestControl = await readControl(this.store, this.now());
    const final = this.dispatchBounds(this.now());
    if (
      !final ||
      stopping?.() ||
      latestControl.state !== 'RUNNING' ||
      latestControl.version !== finalControl.version ||
      current?.status !== 'SENDING' ||
      current.leaseOwner !== this.config.workerId ||
      !current.leaseUntil ||
      current.leaseUntil <= final.latest ||
      final.earliest < d.fireAt ||
      final.latest > d.expiresAt ||
      final.latest >= live.until ||
      quotaMonthKey(final.earliest) !== month ||
      quotaMonthKey(final.latest) !== month ||
      !latestEligibility.eligible ||
      latestEligibility.ctx.bundle.appointment.version !== ctx.bundle.appointment.version ||
      latestEligibility.ctx.policy !== ctx.policy ||
      latestEligibility.ctx.destination.lineTargetId !== ctx.destination.lineTargetId
    ) {
      await retryWriteConflict(this.store, async (tx) => {
        const m = await this.lockFor(tx, sending, this.now());
        const back = await tx.updateDelivery(
          d.id,
          { statuses: ['SENDING'], leaseOwner: this.config.workerId },
          {
            status: d.attempts === 0 ? 'PENDING' : 'RETRY_PENDING',
            attempts: d.attempts,
            firstAttemptAt: d.firstAttemptAt,
            reservedCost: 0,
            estimatedCost: d.estimatedCost,
            liveSession: d.liveSession,
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: this.now(),
          },
        );
        if (back) await this.settleQuota(tx, sending, 'not-sent', this.now(), m);
      });
      return 'released';
    }

    let outcome: PushOutcome;
    try {
      outcome = await (this.deps.pusher as LinePusher).push({
        to: ctx.destination.lineTargetId,
        messages: [built.message],
        retryKey: d.retryKey,
      });
    } catch {
      outcome = {
        kind: 'retryable',
        status: null,
        reason: 'provider-network',
        sent: true,
        retryAfterMs: null,
      };
    }
    return this.record(sending, outcome);
  }

  private async record(d: DeliveryRow, outcome: PushOutcome): Promise<DeliveryStatus> {
    const now = this.now();
    const from: DeliveryStatus[] = ['SENDING'];
    return retryWriteConflict(this.store, async (tx) => {
      const m = await this.lockFor(tx, d, now);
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
          outcome.reason === 'provider-monthly-limit'
            ? 'QUOTA_BLOCKED'
            : d.maybeSent
              ? 'DELIVERY_UNCERTAIN'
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
      if (next)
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
        { maybeSent, httpStatus: outcome.status, reasonCode: outcome.reason },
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
    return d.quotaMonth && d.reservedCost > 0 ? tx.lockQuotaMonth(d.quotaMonth, now) : null;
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
      assetBaseUrl: this.config.assetBaseUrl,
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
    let quota;
    let usage;
    try {
      [quota, usage] = await Promise.all([reader.getQuota(), reader.getConsumption()]);
    } catch {
      return 'unavailable';
    }
    const month = quotaMonthKey(now);
    if (quotaMonthKey(this.now()) !== month) return 'unavailable';
    await retryWriteConflict(this.store, async (tx) => {
      await tx.lockQuotaMonth(month, now);
      // FLOW commits from the last few minutes may not be reflected by LINE yet (approximate,
      // delayed reporting): keep counting them on top of the provider value.
      const recent = await tx.sumDeliveryCost({
        statuses: ['ACCEPTED', 'DELIVERY_UNCERTAIN'],
        includeAmbiguousRetries: true,
        since: new Date(now.getTime() - 10 * 60_000),
      });
      const limit = quota.type === 'limited' ? (quota.value ?? 0) : null;
      await tx.updateQuotaMonth(month, {
        providerType: quota.type,
        providerLimit: limit,
        providerUsed: usage.totalUsage,
        providerReadAt: now,
        committedSinceRead: recent.cost,
        exhaustedAt: limit !== null && usage.totalUsage >= limit ? now : null,
        updatedAt: now,
      });
    });
    this.lastProviderSuccessAt = now;
    return 'ok';
  }

  // ───────────────────────── dry-run plan (read-only)

  async plan(windowMs: number): Promise<PlanEntry[]> {
    const now = this.now();
    const control = await readControl(this.store, now);
    const due = await this.store.listDueReminders({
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
