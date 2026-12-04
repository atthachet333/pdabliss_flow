/**
 * EP05 internal beta cohort (independent audit AUD-003). Access to FLOW and permission to receive
 * PRODUCTION beta reminders are separate owner decisions: approving an account never adds it here.
 *
 *  - Owner only (the routes also require a recent LINE login); every change is audited.
 *  - A member is a verified existing account: ACTIVE, signed in with LINE (linked identity).
 *  - At most PRODUCTION_LIMITS.maxCohort ACTIVE members per approval label, enforced under the
 *    control-row lock so two concurrent additions cannot both pass the check.
 *  - Removal keeps the row (removedAt) as evidence; re-adding reactivates it.
 *  - The worker rechecks membership under the member row lock immediately before every push.
 * No appointment content, LINE identifier or other member's data is exposed to participants.
 */
import type { CohortDto } from '@flow/shared';
import { PRODUCTION_LABEL_RE, PRODUCTION_LIMITS } from '@flow/shared';
import { type Clock, ApiError, badRequest, conflictError, newId } from '../core/context.js';
import { defaultControl } from '../notifications/engine.js';
import type { HeartbeatRow, Store, UserRow } from '../store/types.js';
import { audit } from './audit.js';
import { type Actor, isOwner } from './policy.js';

const RUNNING_WINDOW_MS = 15 * 60_000;

/** The label of a PRODUCTION worker that reported recently (null when none is running). */
export function productionLabel(rows: HeartbeatRow[], now: Date): string | null {
  const h = rows.find(
    (r) =>
      r.mode === 'PRODUCTION' &&
      !r.stoppedAt &&
      r.liveSession &&
      now.getTime() - r.lastBeatAt.getTime() <= RUNNING_WINDOW_MS,
  );
  return h?.liveSession ?? null;
}

export class CohortAdminService {
  constructor(
    private readonly store: Store,
    private readonly clock: Clock,
  ) {}

  private assertOwner(actor: Actor): void {
    if (!isOwner(actor)) throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
  }

  private assertLabel(label: string): void {
    if (!PRODUCTION_LABEL_RE.test(label)) throw badRequest('LABEL_INVALID');
  }

  private async privateChat(user: UserRow): Promise<boolean> {
    const identity = await this.store.getIdentityByUserId(user.id);
    if (!identity) return false;
    const d = await this.store.getDestinationByTarget(identity.lineUserId);
    return !!d && d.kind === 'PRIVATE_USER' && d.status === 'ACTIVE' && d.userId === user.id;
  }

  async view(actor: Actor, requested?: string): Promise<CohortDto> {
    this.assertOwner(actor);
    const now = this.clock();
    const running = productionLabel(
      await this.store.listHeartbeats({ since: new Date(now.getTime() - 3_600_000), limit: 10 }),
      now,
    );
    if (requested !== undefined) this.assertLabel(requested);
    const label = requested ?? running;
    const base = { label, productionLabel: running, limit: PRODUCTION_LIMITS.maxCohort };
    if (!label) return { ...base, members: [], candidates: [] };
    const rows = await this.store.listCohortMembers({ cohort: label, activeOnly: true, limit: 50 });
    const users = new Map(
      (await this.store.getUsers(rows.map((r) => r.userId))).map((u) => [u.id, u]),
    );
    const members = [];
    for (const r of rows) {
      const u = users.get(r.userId);
      members.push({
        userId: r.userId,
        displayName: u?.displayName ?? '',
        userStatus: u?.status ?? 'UNKNOWN',
        privateChat: u ? await this.privateChat(u) : false,
        addedAt: r.addedAt.toISOString(),
      });
    }
    const memberIds = new Set(rows.map((r) => r.userId));
    const active = await this.store.listUsers({ statuses: ['ACTIVE'], limit: 200 });
    const candidates = [];
    for (const u of active)
      if (!memberIds.has(u.id))
        candidates.push({
          userId: u.id,
          displayName: u.displayName,
          privateChat: await this.privateChat(u),
        });
    return { ...base, members, candidates };
  }

  async add(actor: Actor, label: string, userId: string): Promise<CohortDto> {
    this.assertOwner(actor);
    this.assertLabel(label);
    const now = this.clock();
    await this.store.transaction(async (tx) => {
      // Global serialization point for cohort changes (the persistent control row).
      if (!(await tx.getControl(true))) await tx.ensureControl(defaultControl(now));
      const user = await tx.getUser(userId, true);
      if (!user) throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
      if (user.status !== 'ACTIVE')
        throw conflictError('USER_NOT_ACTIVE', 'Only an approved, active account can join');
      if (!(await tx.getIdentityByUserId(user.id)))
        throw conflictError('USER_NOT_VERIFIED', 'The account has not signed in with LINE');
      const existing = await tx.getCohortMember(label, userId, true);
      if (existing && existing.removedAt === null)
        throw conflictError('ALREADY_MEMBER', 'Already a beta participant');
      const count = await tx.countActiveCohortMembers(label);
      if (count >= PRODUCTION_LIMITS.maxCohort)
        throw conflictError('COHORT_FULL', `At most ${PRODUCTION_LIMITS.maxCohort} participants`);
      if (existing) {
        const updated = await tx.updateCohortMember(existing.id, existing.version, {
          addedByUserId: actor.user.id,
          addedAt: now,
          removedByUserId: null,
          removedAt: null,
          updatedAt: now,
        });
        if (!updated) throw conflictError('COHORT_CHANGED');
      } else
        await tx.insertCohortMember({
          id: newId(),
          cohort: label,
          userId,
          addedByUserId: actor.user.id,
          addedAt: now,
          removedByUserId: null,
          removedAt: null,
          version: 1,
          updatedAt: now,
        });
      await audit(tx, {
        actorUserId: actor.user.id,
        action: 'beta.cohort.added',
        resourceType: 'notification_cohort',
        meta: { label, targetUserId: userId, count: count + 1 },
        at: now,
      });
    });
    return this.view(actor, label);
  }

  async remove(actor: Actor, label: string, userId: string): Promise<CohortDto> {
    this.assertOwner(actor);
    this.assertLabel(label);
    const now = this.clock();
    await this.store.transaction(async (tx) => {
      if (!(await tx.getControl(true))) await tx.ensureControl(defaultControl(now));
      const existing = await tx.getCohortMember(label, userId, true);
      if (!existing || existing.removedAt !== null)
        throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
      const updated = await tx.updateCohortMember(existing.id, existing.version, {
        removedByUserId: actor.user.id,
        removedAt: now,
        updatedAt: now,
      });
      if (!updated) throw conflictError('COHORT_CHANGED');
      await audit(tx, {
        actorUserId: actor.user.id,
        action: 'beta.cohort.removed',
        resourceType: 'notification_cohort',
        meta: { label, targetUserId: userId, count: await tx.countActiveCohortMembers(label) },
        at: now,
      });
    });
    return this.view(actor, label);
  }
}
