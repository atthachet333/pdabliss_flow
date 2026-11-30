/**
 * Synchronous reconciliation hooks (EP03), called inside the domain transaction that causes
 * the change so the queue never disagrees with the committed state. The worker's send-time
 * evaluation remains the authoritative backstop for everything not covered here.
 */
import type { DeliveryReason } from '@flow/shared';
import type { DeliveryStatus, Store } from '../store/types.js';

const QUEUED: DeliveryStatus[] = ['PENDING', 'RETRY_PENDING', 'CLAIMED'];

/** Suppresses every queued delivery to a destination (account offboarding, group unlink). */
export async function suppressQueuedForDestination(
  tx: Store,
  destinationId: string,
  reason: DeliveryReason,
  now: Date,
): Promise<number> {
  return tx.suppressDeliveries({ destinationId }, reason, now);
}

export async function removeWorkspaceDeliveryAccess(
  tx: Store,
  workspaceId: string,
  userId: string,
  now: Date,
): Promise<void> {
  await tx.suppressDeliveries({ workspaceId, creatorId: userId }, 'creator-inactive', now);
  const d = await tx.getPrivateDestination(userId);
  if (d)
    await tx.suppressDeliveries({ workspaceId, destinationId: d.id }, 'recipient-inactive', now);
  await removeWorkspaceGroupGrants(tx, workspaceId, userId);
}

async function removeWorkspaceGroupGrants(tx: Store, workspaceId: string, userId: string) {
  for (const grant of await tx.listDestinationGrants({ userId })) {
    const group = await tx.getDestination(grant.destinationId);
    if (group?.workspaceId === workspaceId) await tx.deleteDestinationGrant(group.id, userId);
  }
}

export async function removeViewerGroupDeliveryAccess(
  tx: Store,
  workspaceId: string,
  userId: string,
  now: Date,
) {
  await removeWorkspaceGroupGrants(tx, workspaceId, userId);
  await tx.suppressDeliveries(
    { creatorId: userId, workspaceId, destinationKind: 'GROUP' },
    'destination-not-authorized',
    now,
  );
}

/**
 * After an appointment's rules changed: queued deliveries whose instant no longer has a
 * SCHEDULED rule (rescheduled, removed, cancelled, paid) are cancelled / suppressed.
 */
export async function reconcileAppointmentDeliveries(
  tx: Store,
  appointmentId: string,
  now: Date,
): Promise<number> {
  const b = await tx.getAppointment(appointmentId);
  const queued = await tx.listDeliveries({
    appointmentIds: [appointmentId],
    statuses: QUEUED,
    limit: 200,
  });
  if (!queued.length) return 0;
  const live = new Set(
    (b?.reminderRules ?? [])
      .filter((r) => r.status === 'SCHEDULED' && r.fireAt)
      .map((r) => (r.fireAt as Date).getTime()),
  );
  const attached = new Set((b?.destinations ?? []).map((d) => d.destinationId));
  let n = 0;
  for (const d of queued) {
    let reason: DeliveryReason | null = null;
    let status: DeliveryStatus = 'CANCELLED';
    if (!b) reason = 'appointment-missing';
    else if (b.appointment.status === 'CANCELLED') reason = 'appointment-cancelled';
    else if (!live.has(d.fireAt.getTime())) {
      if (b.appointment.paymentStatus === 'PAID') {
        reason = 'bill-paid';
        status = 'SUPPRESSED';
      } else reason = 'superseded';
    } else if (!attached.has(d.destinationId)) reason = 'destination-detached';
    if (!reason) continue;
    const ok = await tx.updateDelivery(
      d.id,
      { statuses: QUEUED },
      {
        status: d.maybeSent ? 'DELIVERY_UNCERTAIN' : status,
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

/**
 * A delivery closed ONLY because the instant was temporarily not wanted (bill marked paid then
 * corrected to unpaid, a time changed and changed back, a destination removed and re-added)
 * is re-opened when a SCHEDULED rule produces the same identity again — but never one that was
 * attempted, possibly sent, cancelled with its appointment, or closed for an account/permission
 * reason (reactivation never replays notifications blindly).
 */
export const REVIVABLE_REASONS: ReadonlySet<string> = new Set([
  'bill-paid',
  'superseded',
  'destination-detached',
]);

export async function reviveDeliveries(
  store: Store,
  candidates: { dedupeKey: Uint8Array; appointmentId: string; fireAt: Date; expiresAt: Date }[],
  now: Date,
): Promise<number> {
  const wanted = new Set(candidates.map((c) => Buffer.from(c.dedupeKey).toString('hex')));
  const ids = [...new Set(candidates.map((c) => c.appointmentId))];
  if (!ids.length) return 0;
  const closed = await store.listDeliveries({
    appointmentIds: ids,
    statuses: ['CANCELLED', 'SUPPRESSED'],
    limit: 2000,
  });
  let n = 0;
  for (const d of closed) {
    if (!wanted.has(Buffer.from(d.dedupeKey).toString('hex'))) continue;
    if (!REVIVABLE_REASONS.has(d.reasonCode ?? '') || d.attempts > 0 || d.maybeSent) continue;
    if (d.expiresAt.getTime() <= now.getTime()) continue;
    const ok = await store.updateDelivery(
      d.id,
      { statuses: ['CANCELLED', 'SUPPRESSED'] },
      {
        status: 'PENDING',
        reasonCode: null,
        completedAt: null,
        nextAttemptAt: d.fireAt,
        updatedAt: now,
      },
    );
    if (ok) n += 1;
  }
  return n;
}
