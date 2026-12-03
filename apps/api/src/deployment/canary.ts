/**
 * EP05 production canary checks (read-only). Used by `flow-admin canary-preflight` and
 * `flow-admin canary-status`, which scripts/flow-deploy.ps1 runs before starting, while watching
 * and after ending an owner-approved bounded LIVE_TEST canary.
 *
 * Nothing here writes to the database or sends anything. The LINE calls are read-only GETs
 * (quota, consumption, friend profile). Output never contains LINE ids, names, message content or
 * appointment text: only states, counts and FLOW ids the owner already approved.
 */
import type { DeliveryStatus } from '@flow/shared';
import type { LineMessagingReader } from '../line/messaging.js';
import type { DeliveryRow, Store } from '../store/types.js';

/** Statuses that can still lead to a LINE request. */
export const CANARY_ACTIVE_STATUSES: DeliveryStatus[] = [
  'PENDING',
  'RETRY_PENDING',
  'CLAIMED',
  'SENDING',
];

const IN_FLIGHT: DeliveryStatus[] = ['CLAIMED', 'SENDING', 'RETRY_PENDING'];

export interface CanaryPreflightInput {
  destinationId: string;
  session: string;
  cap: number;
  until: Date;
  now: Date;
}

export interface CanaryPreflight {
  ok: boolean;
  problems: string[];
  control: string | null;
  destination: {
    kind: string;
    status: string;
    ownersOwnChat: boolean;
    friendRegistry: string;
  } | null;
  sessionAttempts: number;
  activeDueInWindow: number;
  line: {
    friend: 'yes' | 'no' | 'unavailable';
    quotaType: 'limited' | 'none' | null;
    remaining: number | null;
  };
}

const lineFailure = (e: unknown) =>
  e && typeof e === 'object' && 'kind' in e ? String((e as { kind: unknown }).kind) : 'error';

/**
 * Every gate a production canary must pass before its worker may start. `reader` is null when
 * the deployment has no LINE token (the rehearsal target): the LINE gates then fail closed.
 */
export async function canaryPreflight(
  store: Store,
  reader: LineMessagingReader | null,
  input: CanaryPreflightInput,
): Promise<CanaryPreflight> {
  const problems: string[] = [];
  const control = await store.getControl();
  if (control?.state !== 'EMERGENCY_STOP')
    problems.push(`delivery control is ${control?.state ?? 'absent'}, not EMERGENCY_STOP`);

  let destination: CanaryPreflight['destination'] = null;
  let lineTarget: string | null = null;
  const d = await store.getDestination(input.destinationId);
  if (!d) problems.push('the approved destination does not exist in this database');
  else {
    const owner = d.userId ? await store.getUser(d.userId) : null;
    const ident = d.userId ? await store.getIdentityByUserId(d.userId) : null;
    const ownersOwnChat =
      d.kind === 'PRIVATE_USER' &&
      !!owner &&
      owner.globalRole === 'OWNER' &&
      owner.status === 'ACTIVE' &&
      !!ident &&
      ident.lineUserId === d.lineTargetId;
    const friend = await store.getLineFriend(d.lineTargetId);
    destination = {
      kind: d.kind,
      status: d.status,
      ownersOwnChat,
      friendRegistry: friend?.status ?? 'NOT_RECORDED',
    };
    if (d.kind !== 'PRIVATE_USER') problems.push('group destinations are never accepted');
    if (d.status !== 'ACTIVE') problems.push('the approved destination is not ACTIVE');
    if (!ownersOwnChat)
      problems.push("the approved destination is not the active owner's own private chat");
    if (friend?.status === 'BLOCKED') problems.push('the owner has blocked Sally');
    lineTarget = d.lineTargetId;
  }

  // A session label is single-use: any earlier attempt under it means the approval is spent.
  const sessionAttempts = (await store.listDeliveries({ liveSession: input.session, limit: 50 }))
    .length;
  if (sessionAttempts > 0)
    problems.push(`session ${input.session} was already used (${sessionAttempts} attempt(s))`);

  // Reminders already due inside the window would be consumed by the canary worker (anything
  // not approved is suppressed for good). The canary starts with an empty queue.
  const due = await store.countDeliveries({
    statuses: CANARY_ACTIVE_STATUSES,
    dueBefore: input.until,
  });
  const activeDueInWindow = Object.values(due).reduce((a, b) => a + (b ?? 0), 0);
  if (activeDueInWindow > 0)
    problems.push(`${activeDueInWindow} reminder(s) are already due inside the canary window`);

  const line: CanaryPreflight['line'] = { friend: 'unavailable', quotaType: null, remaining: null };
  if (!reader) problems.push('no LINE channel token on this deployment (LINE gates unavailable)');
  else {
    if (lineTarget && reader.getProfileName) {
      try {
        await reader.getProfileName(lineTarget); // 200 only while the owner is Sally's friend
        line.friend = 'yes';
      } catch (e) {
        line.friend = lineFailure(e) === 'unexpected-status' ? 'no' : 'unavailable';
      }
    }
    if (line.friend !== 'yes') problems.push(`LINE friendship check: ${line.friend}`);
    try {
      const [q, c] = await Promise.all([reader.getQuota(), reader.getConsumption()]);
      line.quotaType = q.type;
      line.remaining = q.type === 'limited' ? (q.value ?? 0) - c.totalUsage : null;
      if (q.type === 'limited' && (line.remaining ?? 0) < input.cap)
        problems.push(`LINE quota remaining ${line.remaining} is below the cap ${input.cap}`);
    } catch (e) {
      problems.push(`LINE quota check failed (${lineFailure(e)})`);
    }
  }
  return {
    ok: problems.length === 0,
    problems,
    control: control?.state ?? null,
    destination,
    sessionAttempts,
    activeDueInWindow,
    line,
  };
}

export interface CanaryDeliveryView {
  id: string;
  status: DeliveryStatus;
  toCanaryDestination: boolean;
  attempts: number;
  reasonCode: string | null;
  httpStatus: number | null;
  providerRequestRecorded: boolean;
  liveSession: string | null;
  estimatedCost: number | null;
  fireAt: string;
  completedAt: string | null;
}

export interface CanaryStatus {
  control: string | null;
  controlVersion: number | null;
  session: {
    attempts: number;
    byStatus: Partial<Record<DeliveryStatus, number>>;
    inFlight: number;
    accepted: number;
    otherDestinations: number;
  };
  sinceDeliveries: CanaryDeliveryView[];
  allByStatus: Partial<Record<DeliveryStatus, number>>;
  quotaMonth: { month: string; committedTotal: number; reserved: number } | null;
}

const view = (r: DeliveryRow, destinationId: string): CanaryDeliveryView => ({
  id: r.id,
  status: r.status,
  toCanaryDestination: r.destinationId === destinationId,
  attempts: r.attempts,
  reasonCode: r.reasonCode,
  httpStatus: r.httpStatus,
  providerRequestRecorded: !!r.providerRequestId,
  liveSession: r.liveSession,
  estimatedCost: r.estimatedCost,
  fireAt: r.fireAt.toISOString(),
  completedAt: r.completedAt?.toISOString() ?? null,
});

/** Sanitized ledger view of a canary session and of every delivery due since `since`. */
export async function canaryStatus(
  store: Store,
  input: { destinationId: string; session: string; since: Date; month: string },
): Promise<CanaryStatus> {
  const control = await store.getControl();
  const mine = await store.listDeliveries({ liveSession: input.session, limit: 50 });
  const byStatus: Partial<Record<DeliveryStatus, number>> = {};
  for (const r of mine) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const since = await store.listDeliveries({ fireFrom: input.since, order: 'asc', limit: 200 });
  const q = await store.getQuotaMonth(input.month);
  return {
    control: control?.state ?? null,
    controlVersion: control?.version ?? null,
    session: {
      attempts: mine.length,
      byStatus,
      // A retry (same LINE retry key) may still follow: the canary is not over yet.
      inFlight: mine.filter((r) => IN_FLIGHT.includes(r.status)).length,
      accepted: mine.filter((r) => r.status === 'ACCEPTED').length,
      otherDestinations: mine.filter((r) => r.destinationId !== input.destinationId).length,
    },
    sinceDeliveries: since.map((r) => view(r, input.destinationId)),
    allByStatus: await store.countDeliveries({}),
    quotaMonth: q
      ? { month: q.month, committedTotal: q.committedTotal, reserved: q.reserved }
      : null,
  };
}
