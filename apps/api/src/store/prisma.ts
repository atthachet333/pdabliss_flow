/**
 * MariaDB Store (Prisma 7 + @prisma/adapter-mariadb). See store/types.ts for the contract.
 *
 * - Every pool connection runs `SET time_zone = '+00:00'`; DATETIME values are UTC.
 * - DATE columns are mapped to/from "YYYY-MM-DD" without any time-zone arithmetic.
 * - Unique/foreign-key violations become StoreConflictError (no driver details leak).
 * - The appointment visibility predicate lives in ONE place: visibleWhere().
 */
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import {
  type Appointment as PAppointment,
  type AppointmentSeries as PSeries,
  type AuditLog as PAuditLog,
  type Invitation as PInvitation,
  Prisma,
  PrismaClient,
  type Session as PSession,
} from '../generated/prisma/client.js';
import { type DbPurpose, assertDatabaseTarget } from '../db/guard.js';
import {
  assertDeploymentTarget,
  checkConnectionFacts,
  type DeploymentPolicy,
  IDENTITY_SQL,
} from '../deployment/policy.js';
import { assertFailClosedWhere } from './fail-closed.js';
import {
  type AccessRequestRow,
  type AppointmentBundle,
  type AppointmentEventRow,
  type AppointmentQuery,
  type AppointmentRow,
  type AuditRow,
  type DestinationGrantRow,
  type DestinationRow,
  type IdempotencyRow,
  type InvitationRow,
  type LineIdentityRow,
  type MemberRow,
  type PreferenceRow,
  type ControlRow,
  type DeliveryPatch,
  type DeliveryQuery,
  type AppointmentViewScope,
  type DeliverySuppressionScope,
  type DeliveryRow,
  type DeliveryStatus,
  type DueReminderRow,
  type FriendshipStatus,
  type HeartbeatRow,
  type LineFriendRow,
  type CohortMemberRow,
  type MonitorCheckRow,
  type MonitorIncidentRow,
  type QuotaMonthRow,
  type ReminderActivityRow,
  type ReminderStatus,
  type SeriesRow,
  type SessionRow,
  type Store,
  StoreConflictError,
  StoreTransactionConflictError,
  type UserRow,
  type WebhookEventRow,
  type WorkspaceRow,
} from './types.js';

type Db = PrismaClient | Prisma.TransactionClient;

type PDelivery = Prisma.NotificationDeliveryGetPayload<object>;
const mapDelivery = (d: PDelivery): DeliveryRow => ({ ...d, dedupeKey: d.dedupeKey });
const mapQuota = (q: Prisma.LineQuotaMonthGetPayload<object>): QuotaMonthRow => ({
  ...q,
  providerType: q.providerType === 'limited' || q.providerType === 'none' ? q.providerType : null,
});

function deliveryWhere(
  q: Omit<DeliveryQuery, 'limit' | 'offset' | 'order'> & { dueBefore?: Date },
): Prisma.NotificationDeliveryWhereInput {
  const fire =
    q.fireFrom || q.fireTo
      ? {
          fireAt: {
            ...(q.fireFrom ? { gte: q.fireFrom } : {}),
            ...(q.fireTo ? { lte: q.fireTo } : {}),
          },
        }
      : {};
  return {
    ...(q.statuses ? { status: { in: q.statuses } } : {}),
    ...fire,
    ...(q.appointmentIds ? { appointmentId: { in: q.appointmentIds } } : {}),
    ...(q.destinationIds ? { destinationId: { in: q.destinationIds } } : {}),
    ...(q.liveSession !== undefined ? { liveSession: q.liveSession } : {}),
    ...(q.dueBefore ? { nextAttemptAt: { lte: q.dueBefore } } : {}),
  };
}

const bytes = (b: Uint8Array): Uint8Array<ArrayBuffer> => Uint8Array.from(b);
const toDate = (d: string): Date => new Date(`${d}T00:00:00.000Z`);
const fromDate = (d: Date): string => d.toISOString().slice(0, 10);

function conflict(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') throw new StoreConflictError('unique');
    if (err.code === 'P2003') throw new StoreConflictError('foreign-key');
  }
  throw err;
}

async function guarded<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    return conflict(err);
  }
}

function mapAppointment(a: PAppointment): AppointmentRow {
  return {
    id: a.id,
    workspaceId: a.workspaceId,
    createdByUserId: a.createdByUserId,
    title: a.title,
    category: a.category,
    allDay: a.allDay,
    timeZone: a.timeZone,
    startDate: fromDate(a.startDate),
    endDate: fromDate(a.endDate),
    startAt: a.startAt,
    endAt: a.endAt,
    location: a.location,
    notes: a.notes,
    visibility: a.visibility,
    status: a.status,
    version: a.version,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    cancelledAt: a.cancelledAt,
    cancelledByUserId: a.cancelledByUserId,
    kind: a.kind,
    seriesId: a.seriesId,
    occurrenceDate: a.occurrenceDate ? fromDate(a.occurrenceDate) : null,
    isException: a.isException,
    // DECIMAL(14,2) → exact string; Decimal.toFixed never goes through binary floating point.
    amount: a.amount === null ? null : a.amount.toFixed(2),
    currency: a.currency,
    paymentStatus: a.paymentStatus,
    paidAt: a.paidAt,
    paidByUserId: a.paidByUserId,
  };
}

function appointmentData(a: AppointmentRow) {
  return {
    ...a,
    kind: a.kind ?? 'EVENT',
    seriesId: a.seriesId ?? null,
    occurrenceDate: a.occurrenceDate ? toDate(a.occurrenceDate) : null,
    isException: a.isException ?? false,
    amount: a.amount ?? null,
    currency: a.currency ?? null,
    paymentStatus: a.paymentStatus ?? null,
    paidAt: a.paidAt ?? null,
    paidByUserId: a.paidByUserId ?? null,
    startDate: toDate(a.startDate),
    endDate: toDate(a.endDate),
  };
}

function mapSeries(r: PSeries): SeriesRow {
  return {
    ...r,
    untilDate: r.untilDate ? fromDate(r.untilDate) : null,
    startDate: fromDate(r.startDate),
    generatedThrough: r.generatedThrough ? fromDate(r.generatedThrough) : null,
    template: r.template ?? null,
  };
}

function seriesData(r: Partial<SeriesRow>) {
  const { untilDate, startDate, generatedThrough, template, ...rest } = r;
  return {
    ...rest,
    ...(untilDate !== undefined ? { untilDate: untilDate ? toDate(untilDate) : null } : {}),
    ...(startDate !== undefined ? { startDate: toDate(startDate) } : {}),
    ...(generatedThrough !== undefined
      ? { generatedThrough: generatedThrough ? toDate(generatedThrough) : null }
      : {}),
    ...(template !== undefined
      ? {
          template: template === null ? Prisma.DbNull : (template as Prisma.InputJsonValue),
        }
      : {}),
  };
}

const bundleInclude = {
  accessGrants: true,
  destinations: true,
  reminderRules: { orderBy: { position: 'asc' as const } },
} satisfies Prisma.AppointmentInclude;

function mapBundle(
  a: Prisma.AppointmentGetPayload<{ include: typeof bundleInclude }>,
): AppointmentBundle {
  return {
    appointment: mapAppointment(a),
    accessGrants: a.accessGrants,
    destinations: a.destinations,
    reminderRules: a.reminderRules,
  };
}

const mapSession = (s: PSession): SessionRow => ({ ...s, keyHash: s.keyHash });
const mapInvitation = (i: PInvitation): InvitationRow => ({ ...i, tokenHash: i.tokenHash });
const mapAudit = (a: PAuditLog): AuditRow => ({
  ...a,
  metadata: (a.metadata as Record<string, unknown> | null) ?? null,
});

/**
 * `purpose` is a development/test purpose (db/guard.ts) or, in EP05, a resolved deployment
 * policy (deployment/policy.ts). The two paths never accept each other's databases.
 */
export function createPrismaClient(
  url: string | undefined,
  purpose: DbPurpose | DeploymentPolicy,
): PrismaClient {
  const t =
    typeof purpose === 'string'
      ? assertDatabaseTarget(url, purpose)
      : assertDeploymentTarget(url, purpose);
  const adapter = new PrismaMariaDb({
    host: t.host === 'localhost' ? '127.0.0.1' : t.host,
    port: t.port,
    user: t.user,
    password: t.password,
    database: t.database,
    connectionLimit: purpose === 'test' ? 4 : 8,
    connectTimeout: 5000,
    acquireTimeout: 10000,
    initSql: "SET time_zone = '+00:00'",
  });
  // Every model operation is checked: a `where` containing an explicit undefined (which Prisma
  // would silently drop, matching every row) is refused before reaching MariaDB.
  return new PrismaClient({ adapter }).$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          assertFailClosedWhere(model, operation, args);
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
}

export class PrismaStore implements Store {
  constructor(
    private readonly root: PrismaClient,
    private readonly db: Db = root,
    private readonly nested = false,
  ) {}

  async transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T> {
    if (this.nested) return fn(this);
    try {
      return await this.root.$transaction((tx) => fn(new PrismaStore(this.root, tx, true)), {
        maxWait: 5000,
        timeout: 15000,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError) {
        const adapter = err.meta?.driverAdapterError as
          { cause?: { originalCode?: string } } | undefined;
        // MariaDB ER_CHECKREAD (1020) is exposed by Prisma as a generic external error.
        if (
          err.code === 'P2034' ||
          (err.code === 'P2039' && adapter?.cause?.originalCode === '1020')
        )
          throw new StoreTransactionConflictError();
      }
      throw err;
    }
  }

  /**
   * Start-up check: the live connection must be the expected database with a UTC session.
   * Throws (server refuses to start) instead of running against anything else.
   */
  async verifyConnection(expectedDatabase: string): Promise<void> {
    const [row] = await this.root.$queryRawUnsafe<{ db: string | null; tz: string }[]>(
      'SELECT DATABASE() AS db, @@session.time_zone AS tz',
    );
    if (row?.db !== expectedDatabase)
      throw new Error(`Connected database is not ${expectedDatabase}`);
    if (row.tz !== '+00:00') throw new Error('Database session time zone is not UTC');
  }

  /**
   * EP05 deployment start-up check: database, account, server host, UTC session, foreign keys
   * and the account's real grants. Messages start with "Connected" and never contain secrets
   * (SHOW GRANTS output may contain a password hash; it is inspected, never printed).
   */
  async verifyDeploymentIdentity(policy: DeploymentPolicy): Promise<void> {
    const [row] = await this.root.$queryRawUnsafe<
      {
        db: string | null;
        cu: string | null;
        tz: string | null;
        fk: number | bigint | null;
        host: string | null;
        version: string | null;
      }[]
    >(IDENTITY_SQL);
    const grants = await this.root.$queryRawUnsafe<Record<string, string>[]>('SHOW GRANTS');
    const problems = checkConnectionFacts(
      {
        database: row?.db ?? null,
        currentUser: row?.cu ?? null,
        timeZone: row?.tz ?? null,
        foreignKeyChecks: row?.fk === null || row?.fk === undefined ? null : Number(row.fk),
        serverHostname: row?.host ?? null,
        version: row?.version ?? null,
        grants: grants.map((g) => String(Object.values(g)[0] ?? '')),
      },
      policy,
    );
    if (problems.length)
      throw new Error(`Connected ${policy.target} database refused: ${problems.join('; ')}`);
  }

  /** EP05: production never creates the persistent control row implicitly (it would be RUNNING). */
  async hasControlRow(): Promise<boolean> {
    return (await this.getControl()) !== null;
  }

  async close(): Promise<void> {
    if (!this.nested) await this.root.$disconnect();
  }

  /** The one and only appointment visibility predicate (see docs/EP02-PERMISSION-MATRIX.md). */
  private visibleWhere(viewerUserId: string, workspaceIds: string[]): Prisma.AppointmentWhereInput {
    if (!viewerUserId || !Array.isArray(workspaceIds))
      throw new Error('visibleWhere requires a viewer and workspace scope');
    return {
      workspaceId: { in: workspaceIds },
      OR: [
        { createdByUserId: viewerUserId },
        { visibility: 'WORKSPACE' },
        { visibility: 'SELECTED', accessGrants: { some: { userId: viewerUserId } } },
      ],
    };
  }

  // ───────── users & identities
  async findIdentityByLineUserId(lineUserId: string) {
    const i = await this.db.lineIdentity.findUnique({
      where: { lineUserId },
      include: { user: true },
    });
    if (!i) return null;
    const { user, ...identity } = i;
    return { identity, user };
  }
  async getIdentityByUserId(userId: string) {
    return this.db.lineIdentity.findUnique({ where: { userId } });
  }
  async createUserWithIdentity(user: UserRow, identity: LineIdentityRow) {
    const { userId: _userId, ...ident } = identity;
    await guarded(this.db.user.create({ data: { ...user, lineIdentity: { create: ident } } }));
  }
  async updateIdentityVerifiedAt(userId: string, at: Date) {
    await this.db.lineIdentity.updateMany({ where: { userId }, data: { lastVerifiedAt: at } });
  }
  async getUser(id: string, lock = false) {
    if (!lock) return this.db.user.findUnique({ where: { id } });
    const rows = await this.db.$queryRaw<
      UserRow[]
    >`SELECT * FROM users WHERE id = ${id} FOR UPDATE`;
    return rows[0] ?? null;
  }
  async getUsers(ids: string[]) {
    if (!ids.length) return [];
    return this.db.user.findMany({ where: { id: { in: ids } } });
  }
  async updateUser(
    id: string,
    patch: Partial<
      Pick<UserRow, 'displayName' | 'status' | 'globalRole' | 'lastLoginAt' | 'statusChangedAt'>
    >,
    opts: { now: Date; expectAuthzVersion?: number; bumpAuthz?: boolean },
  ) {
    const n = await this.db.user.updateMany({
      where: {
        id,
        ...(opts.expectAuthzVersion !== undefined ? { authzVersion: opts.expectAuthzVersion } : {}),
      },
      data: {
        ...patch,
        updatedAt: opts.now,
        ...(opts.bumpAuthz ? { authzVersion: { increment: 1 } } : {}),
      },
    });
    return n.count === 1 ? this.getUser(id) : null;
  }
  async listUsers(q: {
    statuses?: UserRow['status'][];
    globalRoles?: UserRow['globalRole'][];
    ids?: string[];
    text?: string;
    limit: number;
    offset?: number;
  }) {
    return this.db.user.findMany({
      where: {
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
        ...(q.globalRoles ? { globalRole: { in: q.globalRoles } } : {}),
        ...(q.ids ? { id: { in: q.ids } } : {}),
        ...(q.text ? { displayName: { contains: q.text } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: q.limit,
      skip: q.offset ?? 0,
    });
  }
  async countUsers(q: { statuses?: UserRow['status'][]; globalRoles?: UserRow['globalRole'][] }) {
    return this.db.user.count({
      where: {
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
        ...(q.globalRoles ? { globalRole: { in: q.globalRoles } } : {}),
      },
    });
  }

  // ───────── sessions
  async createSession(row: SessionRow) {
    await guarded(this.db.session.create({ data: { ...row, keyHash: bytes(row.keyHash) } }));
  }
  async wasLineProofObserved(userId: string, issuedAt: Date) {
    const row = await this.db.session.findFirst({
      where: { userId, lineAuthenticatedAt: issuedAt },
      select: { id: true },
    });
    return row !== null;
  }
  async getSessionByKeyHash(keyHash: Uint8Array) {
    const s = await this.db.session.findUnique({ where: { keyHash: bytes(keyHash) } });
    return s ? mapSession(s) : null;
  }
  async touchSession(id: string, at: Date) {
    await this.db.session.updateMany({ where: { id, endedAt: null }, data: { lastSeenAt: at } });
  }
  async endSession(id: string, reason: NonNullable<SessionRow['endReason']>, at: Date) {
    const n = await this.db.session.updateMany({
      where: { id, endedAt: null },
      data: { endedAt: at, endReason: reason },
    });
    return n.count === 1;
  }
  async endUserSessions(userId: string, reason: NonNullable<SessionRow['endReason']>, at: Date) {
    const n = await this.db.session.updateMany({
      where: { userId, endedAt: null },
      data: { endedAt: at, endReason: reason },
    });
    return n.count;
  }
  async purgeSessions(before: Date) {
    const n = await this.db.session.deleteMany({
      where: { OR: [{ endedAt: { lt: before } }, { absoluteExpiresAt: { lt: before } }] },
    });
    return n.count;
  }

  // ───────── rate limits (single atomic statement; window resets inside MariaDB)
  async hitRateLimit(keyHash: Uint8Array, windowMs: number, now: Date) {
    const k = Buffer.from(keyHash);
    const end = new Date(now.getTime() + windowMs);
    const run = async (db: Db) => {
      await db.$executeRaw`INSERT INTO rate_limit_buckets (keyHash, count, windowEnd) VALUES (${k}, 1, ${end})
        ON DUPLICATE KEY UPDATE
          count = IF(windowEnd <= ${now}, 1, count + 1),
          windowEnd = IF(windowEnd <= ${now}, ${end}, windowEnd)`;
      const row = await db.rateLimitBucket.findUnique({ where: { keyHash: bytes(keyHash) } });
      return { count: row?.count ?? 1, windowEnd: row?.windowEnd ?? end };
    };
    return this.nested ? run(this.db) : this.root.$transaction((tx) => run(tx));
  }
  async purgeRateLimits(now: Date) {
    return (await this.db.rateLimitBucket.deleteMany({ where: { windowEnd: { lte: now } } })).count;
  }

  // ───────── webhook
  async recordWebhookEvent(row: WebhookEventRow) {
    const n = await this.db.webhookEvent.createMany({ data: [row], skipDuplicates: true });
    return n.count === 1 ? ('new' as const) : ('duplicate' as const);
  }
  async purgeWebhookEvents(now: Date) {
    return (await this.db.webhookEvent.deleteMany({ where: { expiresAt: { lte: now } } })).count;
  }
  async purgeIdempotency(now: Date) {
    return (await this.db.idempotencyRecord.deleteMany({ where: { expiresAt: { lte: now } } }))
      .count;
  }

  // ───────── access requests
  async createAccessRequest(row: AccessRequestRow) {
    await guarded(
      this.db.accessRequest.create({
        data: { ...row, openKey: row.status === 'PENDING' ? row.userId : null },
      }),
    );
  }
  async getAccessRequest(id: string) {
    return this.db.accessRequest.findUnique({ where: { id }, omit: { openKey: true } });
  }
  async getOpenAccessRequest(userId: string) {
    return this.db.accessRequest.findUnique({
      where: { openKey: userId },
      omit: { openKey: true },
    });
  }
  async listAccessRequests(q: {
    statuses?: AccessRequestRow['status'][];
    userId?: string;
    limit: number;
  }) {
    return this.db.accessRequest.findMany({
      where: {
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
        ...(q.userId ? { userId: q.userId } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      omit: { openKey: true },
    });
  }
  async countAccessRequests(q: { statuses?: AccessRequestRow['status'][] }) {
    return this.db.accessRequest.count({ where: q.statuses ? { status: { in: q.statuses } } : {} });
  }
  async decideAccessRequest(
    id: string,
    status: Exclude<AccessRequestRow['status'], 'PENDING'>,
    by: string | null,
    at: Date,
  ) {
    const n = await this.db.accessRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: { status, decidedAt: at, decidedByUserId: by, openKey: null },
    });
    return n.count === 1;
  }

  // ───────── invitations
  async createInvitation(row: InvitationRow) {
    await guarded(this.db.invitation.create({ data: { ...row, tokenHash: bytes(row.tokenHash) } }));
  }
  async getInvitation(id: string) {
    const i = await this.db.invitation.findUnique({ where: { id } });
    return i ? mapInvitation(i) : null;
  }
  async getInvitationByTokenHash(hash: Uint8Array) {
    const i = await this.db.invitation.findUnique({ where: { tokenHash: bytes(hash) } });
    return i ? mapInvitation(i) : null;
  }
  async listInvitations(q: { workspaceId?: string; limit: number }) {
    const rows = await this.db.invitation.findMany({
      where: q.workspaceId ? { workspaceId: q.workspaceId } : {},
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: q.limit,
    });
    return rows.map(mapInvitation);
  }
  async redeemInvitation(id: string, userId: string, now: Date) {
    const n = await this.db.invitation.updateMany({
      where: { id, status: 'ACTIVE', expiresAt: { gt: now } },
      data: { status: 'REDEEMED', redeemedByUserId: userId, redeemedAt: now },
    });
    return n.count === 1;
  }
  async revokeInvitation(id: string, now: Date) {
    const n = await this.db.invitation.updateMany({
      where: { id, status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedAt: now },
    });
    return n.count === 1;
  }

  // ───────── workspaces & members
  async createWorkspace(row: WorkspaceRow) {
    await guarded(this.db.workspace.create({ data: row }));
  }
  async getWorkspace(id: string) {
    return this.db.workspace.findUnique({ where: { id } });
  }
  async getPersonalWorkspace(userId: string) {
    return this.db.workspace.findUnique({ where: { personalOwnerId: userId } });
  }
  async countWorkspaces(q: {
    statuses?: WorkspaceRow['status'][];
    kinds?: WorkspaceRow['kind'][];
  }) {
    return this.db.workspace.count({
      where: {
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
        ...(q.kinds ? { kind: { in: q.kinds } } : {}),
      },
    });
  }
  async listWorkspaces(q: { ids?: string[]; statuses?: WorkspaceRow['status'][]; limit: number }) {
    return this.db.workspace.findMany({
      where: {
        ...(q.ids ? { id: { in: q.ids } } : {}),
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
    });
  }
  async updateWorkspace(
    id: string,
    expectedVersion: number,
    patch: Partial<Pick<WorkspaceRow, 'name' | 'kind' | 'status' | 'archivedAt'>>,
    now: Date,
  ) {
    const n = await this.db.workspace.updateMany({
      where: { id, version: expectedVersion },
      data: { ...patch, updatedAt: now, version: { increment: 1 } },
    });
    return n.count === 1 ? this.getWorkspace(id) : null;
  }
  async upsertMember(row: MemberRow) {
    return guarded(
      this.db.workspaceMember.upsert({
        where: { workspaceId_userId: { workspaceId: row.workspaceId, userId: row.userId } },
        create: row,
        update: {
          role: row.role,
          status: row.status,
          updatedAt: row.updatedAt,
          addedByUserId: row.addedByUserId,
        },
      }),
    );
  }
  async getMember(workspaceId: string, userId: string) {
    return this.db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
  }
  async listMembers(workspaceId: string, statuses?: MemberRow['status'][]) {
    return this.db.workspaceMember.findMany({
      where: { workspaceId, ...(statuses ? { status: { in: statuses } } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
  async listMembershipsForUser(userId: string, statuses?: MemberRow['status'][]) {
    return this.db.workspaceMember.findMany({
      where: { userId, ...(statuses ? { status: { in: statuses } } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
  async updateMember(
    workspaceId: string,
    userId: string,
    patch: Partial<Pick<MemberRow, 'role' | 'status' | 'colorToken'>>,
    now: Date,
  ) {
    const n = await this.db.workspaceMember.updateMany({
      where: { workspaceId, userId },
      data: { ...patch, updatedAt: now },
    });
    return n.count === 1 ? this.getMember(workspaceId, userId) : null;
  }

  // ───────── destinations
  async getDestination(id: string, lock = false) {
    if (lock) await this.db.$queryRaw`SELECT id FROM line_destinations WHERE id = ${id} FOR UPDATE`;
    return this.db.lineDestination.findUnique({ where: { id } });
  }
  async getDestinationByTarget(lineTargetId: string, lock = false) {
    if (lock)
      await this.db
        .$queryRaw`SELECT id FROM line_destinations WHERE lineTargetId = ${lineTargetId} FOR UPDATE`;
    return this.db.lineDestination.findUnique({ where: { lineTargetId } });
  }
  async getPrivateDestination(userId: string) {
    return this.db.lineDestination.findUnique({ where: { userId } });
  }
  async createDestination(row: DestinationRow) {
    await guarded(this.db.lineDestination.create({ data: row }));
  }
  async updateDestination(
    id: string,
    patch: Partial<
      Pick<DestinationRow, 'label' | 'status' | 'workspaceId' | 'audienceSize' | 'lastEventAt'>
    >,
    now: Date,
  ) {
    const n = await this.db.lineDestination.updateMany({
      where: { id },
      data: { ...patch, updatedAt: now },
    });
    return n.count === 1 ? this.getDestination(id) : null;
  }
  async listDestinations(q: {
    ids?: string[];
    statuses?: DestinationRow['status'][];
    kinds?: DestinationRow['kind'][];
    workspaceIds?: string[];
    limit: number;
  }) {
    return this.db.lineDestination.findMany({
      where: {
        ...(q.ids ? { id: { in: q.ids } } : {}),
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
        ...(q.kinds ? { kind: { in: q.kinds } } : {}),
        ...(q.workspaceIds ? { workspaceId: { in: q.workspaceIds } } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
    });
  }
  async createDestinationGrant(row: DestinationGrantRow) {
    await guarded(this.db.destinationGrant.create({ data: row }));
  }
  async deleteDestinationGrant(destinationId: string, userId: string) {
    const n = await this.db.destinationGrant.deleteMany({ where: { destinationId, userId } });
    return n.count > 0;
  }
  async listDestinationGrants(q: { destinationId?: string; userId?: string }) {
    return this.db.destinationGrant.findMany({
      where: {
        ...(q.destinationId ? { destinationId: q.destinationId } : {}),
        ...(q.userId ? { userId: q.userId } : {}),
      },
    });
  }

  // ───────── appointments
  private async replaceChildren(id: string, b: Partial<Omit<AppointmentBundle, 'appointment'>>) {
    if (b.accessGrants) {
      await this.db.appointmentAccess.deleteMany({ where: { appointmentId: id } });
      if (b.accessGrants.length)
        await guarded(this.db.appointmentAccess.createMany({ data: b.accessGrants }));
    }
    if (b.destinations) {
      await this.db.appointmentDestination.deleteMany({ where: { appointmentId: id } });
      if (b.destinations.length)
        await guarded(this.db.appointmentDestination.createMany({ data: b.destinations }));
    }
    if (b.reminderRules) {
      await this.db.reminderRule.deleteMany({ where: { appointmentId: id } });
      if (b.reminderRules.length)
        await guarded(this.db.reminderRule.createMany({ data: b.reminderRules }));
    }
  }
  async createAppointment(b: AppointmentBundle) {
    await guarded(this.db.appointment.create({ data: appointmentData(b.appointment) }));
    await this.replaceChildren(b.appointment.id, b);
  }
  async getAppointment(id: string) {
    const a = await this.db.appointment.findUnique({ where: { id }, include: bundleInclude });
    return a ? mapBundle(a) : null;
  }
  async updateAppointment(
    id: string,
    expectedVersion: number,
    next: {
      appointment: AppointmentRow;
      accessGrants?: AppointmentBundle['accessGrants'];
      destinations?: AppointmentBundle['destinations'];
      reminderRules?: AppointmentBundle['reminderRules'];
    },
  ) {
    const { id: _id, version: _v, ...rest } = appointmentData(next.appointment);
    const n = await this.db.appointment.updateMany({
      where: { id, version: expectedVersion },
      data: { ...rest, version: expectedVersion + 1 },
    });
    if (n.count !== 1) return false;
    await this.replaceChildren(id, next);
    return true;
  }
  async listAppointments(q: AppointmentQuery) {
    const and: Prisma.AppointmentWhereInput[] = [this.visibleWhere(q.viewerUserId, q.workspaceIds)];
    if (q.from) and.push({ endDate: { gte: toDate(q.from) } });
    if (q.to) and.push({ startDate: { lte: toDate(q.to) } });
    if (q.statuses) and.push({ status: { in: q.statuses } });
    if (q.categories) and.push({ category: { in: q.categories } });
    if (q.text)
      and.push({ OR: [{ title: { contains: q.text } }, { location: { contains: q.text } }] });
    const dir = q.order === 'desc' ? 'desc' : 'asc';
    const rows = await this.db.appointment.findMany({
      where: { AND: and },
      orderBy: [{ startDate: dir }, { startAt: dir }, { id: dir }],
      take: q.limit,
      skip: q.offset ?? 0,
    });
    return rows.map(mapAppointment);
  }
  async getAppointmentBundles(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.db.appointment.findMany({
      where: { id: { in: ids } },
      include: bundleInclude,
    });
    const byId = new Map(rows.map((r) => [r.id, mapBundle(r)]));
    return ids.map((id) => byId.get(id)).filter((b): b is AppointmentBundle => !!b);
  }
  async appendAppointmentEvent(row: AppointmentEventRow) {
    await this.db.appointmentEvent.create({
      data: { ...row, fields: row.fields === null ? Prisma.DbNull : row.fields },
    });
  }
  async createAppointments(bundles: AppointmentBundle[]) {
    if (!bundles.length) return;
    await guarded(
      this.db.appointment.createMany({ data: bundles.map((b) => appointmentData(b.appointment)) }),
    );
    const grants = bundles.flatMap((b) => b.accessGrants);
    const dests = bundles.flatMap((b) => b.destinations);
    const rules = bundles.flatMap((b) => b.reminderRules);
    if (grants.length) await guarded(this.db.appointmentAccess.createMany({ data: grants }));
    if (dests.length) await guarded(this.db.appointmentDestination.createMany({ data: dests }));
    if (rules.length) await guarded(this.db.reminderRule.createMany({ data: rules }));
  }
  async appendAppointmentEvents(rows: AppointmentEventRow[]) {
    if (!rows.length) return;
    await this.db.appointmentEvent.createMany({
      data: rows.map((r) => ({ ...r, fields: r.fields === null ? Prisma.DbNull : r.fields })),
    });
  }
  async deleteAppointments(ids: string[]) {
    if (!ids.length) return 0;
    // Children (grants, destinations, reminder rules, events) cascade with the row.
    return (await this.db.appointment.deleteMany({ where: { id: { in: ids } } })).count;
  }
  async listSeriesOccurrences(seriesId: string, fromDate?: string) {
    const rows = await this.db.appointment.findMany({
      where: {
        seriesId,
        ...(fromDate ? { occurrenceDate: { gte: toDate(fromDate) } } : {}),
      },
      include: bundleInclude,
      orderBy: [{ occurrenceDate: 'asc' }, { id: 'asc' }],
    });
    return rows.map(mapBundle);
  }
  async moveOccurrences(ids: string[], seriesId: string) {
    if (!ids.length) return 0;
    return (
      await guarded(
        this.db.appointment.updateMany({ where: { id: { in: ids } }, data: { seriesId } }),
      )
    ).count;
  }

  // ───────── recurring series
  async createSeries(row: SeriesRow) {
    await guarded(
      this.db.appointmentSeries.create({
        data: seriesData(row) as Prisma.AppointmentSeriesUncheckedCreateInput,
      }),
    );
  }
  async getSeries(id: string) {
    const r = await this.db.appointmentSeries.findUnique({ where: { id } });
    return r ? mapSeries(r) : null;
  }
  async updateSeries(
    id: string,
    expectedVersion: number,
    patch: Partial<
      Omit<SeriesRow, 'id' | 'version' | 'createdAt' | 'createdByUserId' | 'workspaceId'>
    >,
    now: Date,
  ) {
    const n = await this.db.appointmentSeries.updateMany({
      where: { id, version: expectedVersion },
      data: {
        ...(seriesData(patch) as Prisma.AppointmentSeriesUncheckedUpdateManyInput),
        updatedAt: now,
        version: { increment: 1 },
      },
    });
    return n.count === 1 ? this.getSeries(id) : null;
  }
  async listSeriesNeedingExtension(before: string, limit: number) {
    const rows = await this.db.appointmentSeries.findMany({
      where: {
        status: 'ACTIVE',
        OR: [{ generatedThrough: null }, { generatedThrough: { lt: toDate(before) } }],
      },
      orderBy: [{ generatedThrough: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map(mapSeries);
  }

  // ───────── operations
  async visibleAppointmentIds(scope: AppointmentViewScope) {
    const rows = await this.db.appointment.findMany({
      where: this.visibleWhere(scope.viewerUserId, scope.workspaceIds),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async listReminderActivity(q: {
    scope?: AppointmentViewScope;
    fireFrom: Date;
    fireTo: Date;
    statuses?: ReminderStatus[];
    workspaceIds?: string[];
    limit: number;
    offset?: number;
  }): Promise<ReminderActivityRow[]> {
    const rows = await this.db.reminderRule.findMany({
      where: {
        fireAt: { gte: q.fireFrom, lte: q.fireTo },
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
        appointment: {
          AND: [
            ...(q.scope ? [this.visibleWhere(q.scope.viewerUserId, q.scope.workspaceIds)] : []),
            ...(q.workspaceIds ? [{ workspaceId: { in: q.workspaceIds } }] : []),
          ],
        },
      },
      include: { appointment: { include: bundleInclude } },
      orderBy: [{ fireAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      skip: q.offset ?? 0,
    });
    return rows.map(({ appointment, ...rule }) => ({ rule, bundle: mapBundle(appointment) }));
  }
  async countReminderRules(q: {
    scope?: AppointmentViewScope;
    statuses?: ReminderStatus[];
    fireFrom?: Date;
    fireTo?: Date;
  }) {
    const fire =
      q.fireFrom || q.fireTo
        ? {
            fireAt: {
              ...(q.fireFrom ? { gte: q.fireFrom } : {}),
              ...(q.fireTo ? { lte: q.fireTo } : {}),
            },
          }
        : {};
    const rows = await this.db.reminderRule.groupBy({
      by: ['status'],
      where: {
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
        ...(q.scope
          ? { appointment: this.visibleWhere(q.scope.viewerUserId, q.scope.workspaceIds) }
          : {}),
        ...fire,
      },
      _count: { _all: true },
    });
    const out: Partial<Record<ReminderStatus, number>> = {};
    for (const r of rows) out[r.status] = r._count._all;
    return out;
  }
  async countAudit(q: { since: Date; excludeResourceTypes?: string[] }) {
    return this.db.auditLog.count({
      where: {
        createdAt: { gte: q.since },
        ...(q.excludeResourceTypes ? { resourceType: { notIn: q.excludeResourceTypes } } : {}),
      },
    });
  }
  async listIdentities(userIds: string[]) {
    if (!userIds.length) return [];
    return this.db.lineIdentity.findMany({ where: { userId: { in: userIds } } });
  }
  async countOpenSessions(userId: string, now: Date) {
    return this.db.session.count({
      where: { userId, endedAt: null, absoluteExpiresAt: { gt: now } },
    });
  }
  async listAppointmentEvents(appointmentId: string, limit: number) {
    const rows = await this.db.appointmentEvent.findMany({
      where: { appointmentId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map((r) => ({ ...r, fields: (r.fields as string[] | null) ?? null }));
  }

  // ───────── idempotency
  async getIdempotency(userId: string, scope: string, key: string) {
    return this.db.idempotencyRecord.findUnique({
      where: { userId_scope_key: { userId, scope, key } },
    });
  }
  async createIdempotency(row: IdempotencyRow) {
    await guarded(this.db.idempotencyRecord.create({ data: row }));
  }

  // ───────── preferences
  async getPreference(userId: string) {
    const p = await this.db.userPreference.findUnique({ where: { userId } });
    return p ? { ...p, defaultReminders: p.defaultReminders ?? null } : null;
  }
  async upsertPreference(row: PreferenceRow) {
    const data = {
      ...row,
      defaultReminders:
        row.defaultReminders === null || row.defaultReminders === undefined
          ? Prisma.DbNull
          : (row.defaultReminders as Prisma.InputJsonValue),
    };
    await this.db.userPreference.upsert({
      where: { userId: row.userId },
      create: data,
      update: data,
    });
  }

  // ───────── audit
  async appendAudit(row: AuditRow) {
    await this.db.auditLog.create({
      data: {
        ...row,
        metadata: row.metadata === null ? Prisma.DbNull : (row.metadata as Prisma.InputJsonValue),
      },
    });
  }
  async listAudit(q: {
    workspaceId?: string;
    resourceTypes?: string[];
    excludeResourceTypes?: string[];
    limit: number;
    offset?: number;
  }) {
    const rows = await this.db.auditLog.findMany({
      where: {
        ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
        resourceType: {
          ...(q.resourceTypes ? { in: q.resourceTypes } : {}),
          ...(q.excludeResourceTypes ? { notIn: q.excludeResourceTypes } : {}),
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: q.limit,
      skip: q.offset ?? 0,
    });
    return rows.map(mapAudit);
  }

  // ───────── EP03 notification engine
  async listDueReminders(q: {
    scope?: AppointmentViewScope;
    fireFrom: Date;
    fireTo: Date;
    after?: { fireAt: Date; id: string };
    limit: number;
  }): Promise<DueReminderRow[]> {
    const rows = await this.db.reminderRule.findMany({
      where: {
        status: 'SCHEDULED',
        fireAt: { gte: q.fireFrom, lte: q.fireTo },
        ...(q.scope
          ? { appointment: this.visibleWhere(q.scope.viewerUserId, q.scope.workspaceIds) }
          : {}),
        ...(q.after
          ? {
              OR: [
                { fireAt: { gt: q.after.fireAt } },
                { fireAt: q.after.fireAt, id: { gt: q.after.id } },
              ],
            }
          : {}),
      },
      include: { appointment: { include: { destinations: true } } },
      orderBy: [{ fireAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
    });
    return rows.map(({ appointment, ...rule }) => {
      const { destinations, ...a } = appointment;
      return { rule, appointment: mapAppointment(a), destinations };
    });
  }
  async insertDeliveries(rows: DeliveryRow[]) {
    if (!rows.length) return 0;
    const r = await guarded(
      this.db.notificationDelivery.createMany({
        data: rows.map((d) => ({ ...d, dedupeKey: bytes(d.dedupeKey) })),
        skipDuplicates: true,
      }),
    );
    return r.count;
  }
  async lockDeliveryContext(appointmentId: string, workspaceId: string, destinationId: string) {
    await this.db.$queryRaw`SELECT id FROM appointments WHERE id = ${appointmentId} FOR UPDATE`;
    await this.db.$queryRaw`SELECT id FROM workspaces WHERE id = ${workspaceId} FOR UPDATE`;
    await this.db
      .$queryRaw`SELECT id FROM line_destinations WHERE id = ${destinationId} FOR UPDATE`;
  }
  async getDelivery(id: string, lock = false) {
    if (lock) {
      const [row] = await this.db.$queryRaw<
        DeliveryRow[]
      >`SELECT * FROM notification_deliveries WHERE id = ${id} FOR UPDATE`;
      return row ? { ...row, maybeSent: Boolean(row.maybeSent) } : null;
    }
    const d = await this.db.notificationDelivery.findUnique({ where: { id } });
    return d ? mapDelivery(d) : null;
  }
  async listDeliveries(q: DeliveryQuery) {
    const dir = q.order === 'desc' ? 'desc' : 'asc';
    const rows = await this.db.notificationDelivery.findMany({
      where: deliveryWhere(q),
      orderBy: [{ fireAt: dir }, { id: 'asc' }],
      take: q.limit,
      skip: q.offset ?? 0,
    });
    return rows.map(mapDelivery);
  }
  async suppressDeliveries(scope: DeliverySuppressionScope, reason: string, now: Date) {
    const destination = scope.destinationId
      ? Prisma.sql`AND d.destinationId = ${scope.destinationId}`
      : Prisma.empty;
    const creator = scope.creatorId
      ? Prisma.sql`AND EXISTS (SELECT 1 FROM appointments a WHERE a.id = d.appointmentId AND a.createdByUserId = ${scope.creatorId})`
      : Prisma.empty;
    const workspace = scope.workspaceId
      ? Prisma.sql`AND d.workspaceId = ${scope.workspaceId}`
      : Prisma.empty;
    const kind = scope.destinationKind
      ? Prisma.sql`AND d.destinationKind = ${scope.destinationKind}`
      : Prisma.empty;
    return this.db.$executeRaw`
      UPDATE notification_deliveries d
      SET d.reasonCode = ${reason},
        d.leaseOwner = IF(d.status = 'SENDING', d.leaseOwner, NULL),
        d.leaseUntil = IF(d.status = 'SENDING', d.leaseUntil, NULL),
        d.completedAt = IF(d.status = 'SENDING', d.completedAt, ${now}),
        d.updatedAt = ${now},
        d.status = IF(d.status = 'SENDING', d.status, IF(d.maybeSent, 'DELIVERY_UNCERTAIN', 'SUPPRESSED'))
      WHERE d.status IN ('PENDING', 'RETRY_PENDING', 'CLAIMED', 'SENDING') ${destination} ${creator} ${workspace} ${kind}`;
  }
  async countDeliveries(
    q: Omit<DeliveryQuery, 'limit' | 'offset' | 'order'> & { dueBefore?: Date },
  ) {
    const rows = await this.db.notificationDelivery.groupBy({
      by: ['status'],
      where: deliveryWhere(q),
      _count: { _all: true },
    });
    const out: Partial<Record<DeliveryStatus, number>> = {};
    for (const r of rows) out[r.status] = r._count._all;
    return out;
  }
  async oldestDue(now: Date, appointmentIds?: string[]) {
    const r = await this.db.notificationDelivery.findFirst({
      where: deliveryWhere({
        statuses: ['PENDING', 'RETRY_PENDING'],
        dueBefore: now,
        ...(appointmentIds ? { appointmentIds } : {}),
      }),
      orderBy: [{ nextAttemptAt: 'asc' }],
      select: { nextAttemptAt: true },
    });
    return r?.nextAttemptAt ?? null;
  }
  async claimDeliveries(q: { now: Date; limit: number; workerId: string; leaseUntil: Date }) {
    const limit = Math.max(1, Math.min(100, Math.floor(q.limit)));
    // 1. Candidates from a plain (non-locking) read outside any transaction. A locking read with
    //    IN + ORDER BY would lock every scanned row before LIMIT and starve other workers.
    const candidates = await this.db.notificationDelivery.findMany({
      where: { status: { in: ['PENDING', 'RETRY_PENDING'] }, nextAttemptAt: { lte: q.now } },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: limit * 3,
      select: { id: true },
    });
    // 2. Each candidate is claimed in its own short transaction whose FIRST statement is the
    //    primary-key lock with SKIP LOCKED (no read view exists yet, so MariaDB's snapshot
    //    isolation check cannot fire). A row another worker holds or already claimed is skipped.
    const claimed: string[] = [];
    for (const c of candidates) {
      if (claimed.length >= limit) break;
      const one = async (store: PrismaStore) => {
        const locked = await store.db.$queryRaw<
          { id: string }[]
        >`SELECT id FROM notification_deliveries
          WHERE id = ${c.id} AND status IN ('PENDING', 'RETRY_PENDING') AND nextAttemptAt <= ${q.now}
          FOR UPDATE SKIP LOCKED`;
        if (!locked.length) return false;
        const n = await store.db.notificationDelivery.updateMany({
          where: { id: c.id, status: { in: ['PENDING', 'RETRY_PENDING'] } },
          data: {
            status: 'CLAIMED',
            leaseOwner: q.workerId,
            leaseUntil: q.leaseUntil,
            updatedAt: q.now,
          },
        });
        return n.count === 1;
      };
      try {
        if (await (this.nested ? one(this) : this.transaction((tx) => one(tx as PrismaStore))))
          claimed.push(c.id);
      } catch (e) {
        if (!(e instanceof StoreTransactionConflictError)) throw e;
      }
    }
    if (!claimed.length) return [];
    const rows = await this.db.notificationDelivery.findMany({
      where: { id: { in: claimed }, status: 'CLAIMED', leaseOwner: q.workerId },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(mapDelivery);
  }
  async updateDelivery(
    id: string,
    expect: { statuses: DeliveryStatus[]; leaseOwner?: string | null },
    patch: DeliveryPatch,
  ) {
    const n = await this.db.notificationDelivery.updateMany({
      where: {
        id,
        status: { in: expect.statuses },
        ...(expect.leaseOwner !== undefined ? { leaseOwner: expect.leaseOwner } : {}),
      },
      data: patch,
    });
    return n.count === 1 ? this.getDelivery(id) : null;
  }
  async sumLiveSessionCost(liveSession: string, statuses: DeliveryStatus[], excludeId?: string) {
    const r = await this.db.notificationDelivery.aggregate({
      where: {
        liveSession,
        status: { in: statuses },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      _sum: { estimatedCost: true },
    });
    return r._sum.estimatedCost ?? 0;
  }
  async sumDeliveryCost(q: {
    statuses: DeliveryStatus[];
    since: Date;
    appointmentIds?: string[];
    includeAmbiguousRetries?: boolean;
  }) {
    const r = await this.db.notificationDelivery.aggregate({
      where: {
        OR: [
          { status: { in: q.statuses } },
          ...(q.includeAmbiguousRetries
            ? [{ status: 'RETRY_PENDING' as const, maybeSent: true }]
            : []),
        ],
        updatedAt: { gte: q.since },
        ...(q.appointmentIds ? { appointmentId: { in: q.appointmentIds } } : {}),
      },
      _sum: { estimatedCost: true },
      _count: { _all: true },
    });
    return { jobs: r._count._all, cost: r._sum.estimatedCost ?? 0 };
  }
  async lastAcceptedAt(appointmentIds?: string[]) {
    const r = await this.db.notificationDelivery.findFirst({
      where: {
        acceptedAt: { not: null },
        ...(appointmentIds ? { appointmentId: { in: appointmentIds } } : {}),
      },
      orderBy: [{ acceptedAt: 'desc' }],
      select: { acceptedAt: true },
    });
    return r?.acceptedAt ?? null;
  }
  async countSendOutcomes(q: { statuses: DeliveryStatus[]; since: Date }) {
    return this.db.notificationDelivery.count({
      where: {
        status: { in: q.statuses },
        attempts: { gt: 0 },
        mode: { in: ['LIVE_TEST', 'PRODUCTION'] },
        updatedAt: { gte: q.since },
      },
    });
  }

  // ───────── EP05 beta cohort
  async getCohortMember(cohort: string, userId: string, lock = false) {
    if (lock) {
      const [row] = await this.db.$queryRaw<CohortMemberRow[]>`
        SELECT id, cohort, userId, addedByUserId, addedAt, removedByUserId, removedAt, version,
          updatedAt
        FROM notification_cohort_members WHERE cohort = ${cohort} AND userId = ${userId}
        FOR UPDATE`;
      return row ? { ...row, version: Number(row.version) } : null;
    }
    return this.db.notificationCohortMember.findUnique({
      where: { cohort_userId: { cohort, userId } },
    });
  }
  async listCohortMembers(q: {
    cohort?: string;
    userId?: string;
    activeOnly?: boolean;
    limit: number;
  }) {
    return this.db.notificationCohortMember.findMany({
      where: {
        ...(q.cohort !== undefined ? { cohort: q.cohort } : {}),
        ...(q.userId !== undefined ? { userId: q.userId } : {}),
        ...(q.activeOnly ? { removedAt: null } : {}),
      },
      orderBy: [{ addedAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
    });
  }
  async countActiveCohortMembers(cohort: string) {
    return this.db.notificationCohortMember.count({ where: { cohort, removedAt: null } });
  }
  async insertCohortMember(row: CohortMemberRow) {
    await guarded(this.db.notificationCohortMember.create({ data: row }));
  }
  async updateCohortMember(
    id: string,
    expectedVersion: number,
    patch: Partial<
      Pick<
        CohortMemberRow,
        'addedByUserId' | 'addedAt' | 'removedByUserId' | 'removedAt' | 'updatedAt'
      >
    >,
  ) {
    const n = await this.db.notificationCohortMember.updateMany({
      where: { id, version: expectedVersion },
      data: { ...patch, version: { increment: 1 } },
    });
    return n.count === 1 ? this.db.notificationCohortMember.findUnique({ where: { id } }) : null;
  }

  // ───────── EP05 monitor
  async listMonitorChecks() {
    return (await this.db.monitorCheck.findMany({ orderBy: { name: 'asc' } })) as MonitorCheckRow[];
  }
  async upsertMonitorCheck(row: MonitorCheckRow) {
    const { name, ...rest } = row;
    await this.db.monitorCheck.upsert({ where: { name }, create: row, update: rest });
  }
  async getOpenIncident(checkName: string) {
    return (await this.db.monitorIncident.findFirst({
      where: { checkName, status: 'OPEN' },
      orderBy: [{ openedAt: 'desc' }],
    })) as MonitorIncidentRow | null;
  }
  async insertIncident(row: MonitorIncidentRow) {
    await this.db.monitorIncident.create({ data: row });
  }
  async updateIncident(
    id: string,
    patch: Partial<Omit<MonitorIncidentRow, 'id' | 'checkName' | 'openedAt'>>,
  ) {
    await this.db.monitorIncident.updateMany({ where: { id }, data: patch });
  }
  async listIncidents(q: { status?: 'OPEN' | 'RESOLVED'; limit: number }) {
    return (await this.db.monitorIncident.findMany({
      where: q.status ? { status: q.status } : {},
      orderBy: [{ openedAt: 'desc' }, { id: 'asc' }],
      take: q.limit,
    })) as MonitorIncidentRow[];
  }

  async getControl(lock = false) {
    if (lock) {
      // Return the locking read itself. A plain read here would open a snapshot before
      // the reservation takes its quota row lock and could surface MariaDB ER_CHECKREAD.
      const [control] = await this.db.$queryRaw<ControlRow[]>`
        SELECT id, state, reason, changedByUserId, changedAt, quarantineBefore, version, updatedAt
        FROM notification_control WHERE id = 'global' FOR UPDATE`;
      return control ?? null;
    }
    return (await this.db.notificationControl.findUnique({
      where: { id: 'global' },
    })) as ControlRow | null;
  }
  async ensureControl(row: ControlRow) {
    await this.db.notificationControl.createMany({ data: [row], skipDuplicates: true });
    return (await this.getControl()) as ControlRow;
  }
  async updateControl(expectedVersion: number, patch: Partial<Omit<ControlRow, 'id' | 'version'>>) {
    const n = await this.db.notificationControl.updateMany({
      where: { id: 'global', version: expectedVersion },
      data: { ...patch, version: { increment: 1 } },
    });
    return n.count === 1 ? this.getControl() : null;
  }
  async lockQuotaMonth(month: string, now: Date) {
    // Exclusive lock FIRST (an INSERT IGNORE on an existing row takes a shared lock, and two
    // shared-then-exclusive upgrades deadlock). The row is created by the worker's quota
    // refresh outside reservation transactions, so the insert path is rare.
    const lock = () =>
      this.db.$queryRaw<
        {
          month: string;
          providerType: string | null;
          providerLimit: number | null;
          providerUsed: number | null;
          providerReadAt: Date | null;
          reserved: number;
          committedSinceRead: number;
          committedTotal: number;
          exhaustedAt: Date | null;
          updatedAt: Date;
        }[]
      >`SELECT month, providerType, providerLimit, providerUsed, providerReadAt, reserved,
          committedSinceRead, committedTotal, exhaustedAt, updatedAt
        FROM line_quota_months WHERE month = ${month} FOR UPDATE`;
    let rows = await lock();
    if (!rows.length) {
      await this.db.lineQuotaMonth.createMany({
        data: [{ month, reserved: 0, committedSinceRead: 0, committedTotal: 0, updatedAt: now }],
        skipDuplicates: true,
      });
      rows = await lock();
    }
    const r = rows[0];
    if (!r) throw new Error('quota ledger row unavailable');
    return mapQuota({
      ...r,
      providerLimit: r.providerLimit === null ? null : Number(r.providerLimit),
      providerUsed: r.providerUsed === null ? null : Number(r.providerUsed),
      reserved: Number(r.reserved),
      committedSinceRead: Number(r.committedSinceRead),
      committedTotal: Number(r.committedTotal),
    });
  }
  async getQuotaMonth(month: string) {
    const r = await this.db.lineQuotaMonth.findUnique({ where: { month } });
    return r ? mapQuota(r) : null;
  }
  async updateQuotaMonth(month: string, patch: Partial<Omit<QuotaMonthRow, 'month'>>) {
    await this.db.lineQuotaMonth.updateMany({ where: { month }, data: patch });
  }
  async upsertHeartbeat(row: HeartbeatRow) {
    const { workerId, ...rest } = row;
    await this.db.workerHeartbeat.upsert({ where: { workerId }, create: row, update: rest });
  }
  async listHeartbeats(q: { since: Date; limit: number }) {
    return this.db.workerHeartbeat.findMany({
      where: { lastBeatAt: { gte: q.since } },
      orderBy: [{ lastBeatAt: 'desc' }],
      take: q.limit,
    });
  }
  async getLineFriend(lineUserId: string, lock = false) {
    if (lock)
      await this.db
        .$queryRaw`SELECT id FROM line_friends WHERE lineUserId = ${lineUserId} FOR UPDATE`;
    return this.db.lineFriend.findUnique({ where: { lineUserId } });
  }
  async upsertLineFriend(row: LineFriendRow) {
    const { id: _id, lineUserId, createdAt: _c, ...rest } = row;
    await guarded(this.db.lineFriend.upsert({ where: { lineUserId }, create: row, update: rest }));
  }
  async updateLineFriendProfile(lineUserId: string, eventAt: Date, name: string, observedAt: Date) {
    await this.db.lineFriend.updateMany({
      where: { lineUserId, lastEventAt: eventAt, status: 'FOLLOWING' },
      data: { displayName: name, profileObservedAt: observedAt, updatedAt: observedAt },
    });
  }
  async listLineFriends(q: {
    lineUserIds?: string[];
    statuses?: FriendshipStatus[];
    limit: number;
    offset?: number;
  }) {
    return this.db.lineFriend.findMany({
      where: {
        ...(q.lineUserIds ? { lineUserId: { in: q.lineUserIds } } : {}),
        ...(q.statuses ? { status: { in: q.statuses } } : {}),
      },
      orderBy: [{ lastEventAt: 'desc' }, { id: 'asc' }],
      take: q.limit,
      skip: q.offset ?? 0,
    });
  }
  async countLineFriends() {
    const rows = await this.db.lineFriend.groupBy({ by: ['status'], _count: { _all: true } });
    const out: Partial<Record<FriendshipStatus, number>> = {};
    for (const r of rows) out[r.status] = r._count._all;
    return out;
  }
  async webhookStats(since: Date) {
    const last = await this.db.webhookEvent.findFirst({
      orderBy: [{ receivedAt: 'desc' }],
      select: { receivedAt: true },
    });
    const count = await this.db.webhookEvent.count({ where: { receivedAt: { gte: since } } });
    return { lastEventAt: last?.receivedAt ?? null, count };
  }
}
