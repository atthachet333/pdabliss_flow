/**
 * Authoritative send-time eligibility (EP03). Every value is read fresh from the Store at the
 * moment of evaluation — the queue row itself is never trusted beyond its identity
 * (appointment, destination, fireAt). Order matters: the first failing check is the reason.
 *
 *  1. appointment exists                                → else CANCELLED  appointment-missing
 *  2. EP02 synthetic quarantine (created before cutoff) → SUPPRESSED synthetic-quarantine
 *  3. a SCHEDULED rule still fires at exactly fireAt     → else CANCELLED  superseded / cancelled / paid
 *  4. destination still attached to the appointment      → else CANCELLED  destination-detached
 *  5. shared reminderEligibility() (cancelled, paid, due, stale, workspace, creator, destination,
 *     private recipient account + visibility)
 *  6. group authorization: same workspace, creator is workspace ADMIN or holds a grant, and FULL
 *     content only for WORKSPACE-visible appointments
 *  7. private recipient has not blocked Sally (signed unfollow event)
 */
import {
  type DeliveryReason,
  type DeliveryStatus,
  reminderEligibility,
  selectReminderTemplate,
  type SallyTemplateId,
} from '@flow/shared';
import { visibleToUser } from '../domain/policy.js';
import type {
  AppointmentBundle,
  ContentPolicy,
  ControlRow,
  DeliveryRow,
  DestinationRow,
  ReminderRuleRow,
  Store,
  UserRow,
  WorkspaceRow,
} from '../store/types.js';

export interface EligibleContext {
  bundle: AppointmentBundle;
  rule: ReminderRuleRow;
  workspace: WorkspaceRow;
  destination: DestinationRow;
  policy: ContentPolicy;
  template: SallyTemplateId;
  creatorAuthzVersion: number | undefined;
  recipient: UserRow | null;
}

export type Evaluation =
  | { eligible: true; ctx: EligibleContext }
  | { eligible: false; status: DeliveryStatus; reason: DeliveryReason };

const CANCEL_REASONS: ReadonlySet<DeliveryReason> = new Set([
  'appointment-missing',
  'appointment-cancelled',
  'superseded',
  'destination-detached',
  'rule-not-scheduled',
]);

export function terminalFor(reason: DeliveryReason): DeliveryStatus {
  if (reason === 'stale') return 'EXPIRED';
  if (CANCEL_REASONS.has(reason)) return 'CANCELLED';
  return 'SUPPRESSED';
}

/** Per-pass memo so a reconciliation pass reads each row once. Never reused across passes. */
export class EvalCache {
  private m = new Map<string, Promise<unknown>>();
  get<T>(key: string, load: () => Promise<T>): Promise<T> {
    let p = this.m.get(key) as Promise<T> | undefined;
    if (!p) {
      p = load();
      this.m.set(key, p);
    }
    return p;
  }
}

export async function evaluateDelivery(
  store: Store,
  d: Pick<DeliveryRow, 'appointmentId' | 'destinationId' | 'fireAt'>,
  now: Date,
  control: ControlRow,
  opts: { ignoreTiming?: boolean; cache?: EvalCache } = {},
): Promise<Evaluation> {
  const cache = opts.cache ?? new EvalCache();
  const no = (reason: DeliveryReason): Evaluation => ({
    eligible: false,
    status: terminalFor(reason),
    reason,
  });
  const bundle = await cache.get(`a:${d.appointmentId}`, () =>
    store.getAppointment(d.appointmentId),
  );
  if (!bundle) return no('appointment-missing');
  const a = bundle.appointment;

  if (control.quarantineBefore) {
    const series = a.seriesId
      ? await cache.get(`s:${a.seriesId}`, () => store.getSeries(a.seriesId as string))
      : null;
    const createdAt = series ? series.createdAt : a.createdAt;
    if (createdAt.getTime() < control.quarantineBefore.getTime()) return no('synthetic-quarantine');
  }

  const rule = bundle.reminderRules.find(
    (r) => r.status === 'SCHEDULED' && r.fireAt?.getTime() === d.fireAt.getTime(),
  );
  if (!rule) {
    if (a.status === 'CANCELLED') return no('appointment-cancelled');
    if (a.paymentStatus === 'PAID') return no('bill-paid');
    return no('superseded');
  }
  const link = bundle.destinations.find((x) => x.destinationId === d.destinationId);
  if (!link) return no('destination-detached');

  const workspace = await cache.get(`w:${a.workspaceId}`, () => store.getWorkspace(a.workspaceId));
  const destination = await cache.get(`d:${d.destinationId}`, () =>
    store.getDestination(d.destinationId),
  );
  if (!workspace) return no('workspace-inactive');
  if (!destination) return no('destination-inactive');
  const creator = await cache.get(`u:${a.createdByUserId}`, () => store.getUser(a.createdByUserId));
  const creatorMember = await cache.get(`m:${a.workspaceId}:${a.createdByUserId}`, () =>
    store.getMember(a.workspaceId, a.createdByUserId),
  );
  const grantedIds = bundle.accessGrants.map((g) => g.userId);

  let recipient: UserRow | null = null;
  let recipientView: { status: string; canView: boolean } | null = null;
  if (destination.kind === 'PRIVATE_USER' && destination.userId) {
    const uid = destination.userId;
    recipient = await cache.get(`u:${uid}`, () => store.getUser(uid));
    const member = await cache.get(`m:${a.workspaceId}:${uid}`, () =>
      store.getMember(a.workspaceId, uid),
    );
    const activeMember = member?.status === 'ACTIVE';
    recipientView = recipient
      ? {
          status: recipient.status,
          canView: visibleToUser(uid, a.createdByUserId, a.visibility, grantedIds, activeMember),
        }
      : null;
  }

  const shared = reminderEligibility({
    now: opts.ignoreTiming ? (rule.fireAt as Date) : now,
    rule: { status: rule.status, fireAt: rule.fireAt },
    appointment: { status: a.status, paymentStatus: a.paymentStatus },
    creator: {
      status: creator?.status ?? 'REVOKED',
      isActiveMember: creatorMember?.status === 'ACTIVE',
    },
    workspace: { status: workspace.status },
    destination: { status: destination.status, kind: destination.kind, recipient: recipientView },
    deliveryPaused: false,
  });
  if (!shared.eligible) return no(shared.reason);

  if (destination.kind === 'GROUP') {
    if (creatorMember?.role === 'VIEWER') return no('destination-not-authorized');
    if (destination.workspaceId !== a.workspaceId) return no('destination-not-authorized');
    const isAdmin = creatorMember?.status === 'ACTIVE' && creatorMember.role === 'ADMIN';
    if (!isAdmin) {
      const grants = await cache.get(`g:${destination.id}:${a.createdByUserId}`, () =>
        store.listDestinationGrants({ destinationId: destination.id, userId: a.createdByUserId }),
      );
      if (!grants.length) return no('destination-not-authorized');
    }
    if (link.contentPolicy === 'FULL' && a.visibility !== 'WORKSPACE')
      return no('private-content-to-group');
  } else {
    if (!destination.userId) return no('destination-inactive');
    const friend = await cache.get(`f:${destination.lineTargetId}`, () =>
      store.getLineFriend(destination.lineTargetId),
    );
    if (friend?.status === 'BLOCKED') return no('recipient-unfollowed');
  }

  return {
    eligible: true,
    ctx: {
      bundle,
      rule,
      workspace,
      destination,
      policy: link.contentPolicy,
      recipient,
      creatorAuthzVersion: creator?.authzVersion,
      template: selectReminderTemplate({
        kind: a.kind,
        category: link.contentPolicy === 'PRIVACY_SAFE' ? 'business' : a.category,
        ruleKind: rule.kind,
        offsetMinutes: rule.offsetMinutes,
        dayOffset: rule.dayOffset,
        localTime: rule.localTime,
        allDay: a.allDay,
        start: a.startAt,
        fireAt: rule.fireAt,
      }),
    },
  };
}
