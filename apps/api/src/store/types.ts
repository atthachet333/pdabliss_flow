/**
 * Store port (EP02). Two implementations satisfy the same contract tests:
 *   - PrismaStore  (MariaDB via Prisma 7 + @prisma/adapter-mariadb) — dev/test/prod runtime
 *   - MemoryStore  (fast, dependency-free) — unit tests in environments without MariaDB
 *
 * Rules every implementation must follow:
 *   - Row fields mirror apps/api/prisma/schema.prisma (calendar dates as "YYYY-MM-DD").
 *   - Callers always supply timestamps (no database clocks).
 *   - Conditional updates (versions, statuses, single-use tokens) are atomic.
 *   - Unique violations surface as StoreConflictError (never a raw driver error).
 *   - No method returns LINE ids except the identity/destination methods that need them.
 */

export type UserStatus = 'NEW' | 'PENDING' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED' | 'REVOKED';
export type GlobalRole = 'OWNER' | 'ADMIN' | 'USER';
export type SessionEndReason = 'LOGGED_OUT' | 'REVOKED' | 'EXPIRED' | 'REPLACED';
export type AccessRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
export type InvitationStatus = 'ACTIVE' | 'REDEEMED' | 'REVOKED';
export type WorkspaceKind = 'PERSONAL' | 'FAMILY' | 'COMPANY' | 'CUSTOM';
export type WorkspaceStatus = 'ACTIVE' | 'ARCHIVED';
export type WorkspaceRole = 'ADMIN' | 'MEMBER' | 'VIEWER';
export type MemberStatus = 'ACTIVE' | 'REMOVED' | 'LEFT';
export type DestinationKind = 'PRIVATE_USER' | 'GROUP';
export type DestinationStatus = 'PENDING' | 'ACTIVE' | 'DISABLED' | 'REMOVED';
export type AppointmentVisibility = 'PRIVATE' | 'WORKSPACE' | 'SELECTED';
export type AppointmentStatus = 'SCHEDULED' | 'CANCELLED';
export type ContentPolicy = 'FULL' | 'PRIVACY_SAFE';
export type ReminderKind = 'RELATIVE' | 'CALENDAR';
export type ReminderStatus =
  'SCHEDULED' | 'PAST' | 'DISABLED' | 'DUPLICATE' | 'CANCELLED' | 'SUPPRESSED';
export type AppointmentKind = 'EVENT' | 'BILL';
export type PaymentStatus = 'UNPAID' | 'PAID';
export type RecurrenceFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type SeriesStatus = 'ACTIVE' | 'ENDED' | 'CANCELLED';
export type AppointmentEventType =
  | 'CREATED'
  | 'UPDATED'
  | 'RESCHEDULED'
  | 'CANCELLED'
  | 'REMINDERS_CHANGED'
  | 'VISIBILITY_CHANGED'
  | 'DESTINATIONS_CHANGED'
  | 'PAYMENT_CHANGED';

export interface UserRow {
  id: string;
  displayName: string;
  status: UserStatus;
  globalRole: GlobalRole;
  authzVersion: number;
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt: Date | null;
  statusChangedAt: Date | null;
}

export interface LineIdentityRow {
  id: string;
  userId: string;
  lineUserId: string;
  loginChannelId: string;
  createdAt: Date;
  lastVerifiedAt: Date;
}

export interface SessionRow {
  id: string;
  keyHash: Uint8Array;
  userId: string;
  createdAt: Date;
  lineAuthenticatedAt?: Date | null;
  lastSeenAt: Date;
  absoluteExpiresAt: Date;
  endedAt: Date | null;
  endReason: SessionEndReason | null;
}

export interface AccessRequestRow {
  id: string;
  userId: string;
  status: AccessRequestStatus;
  message: string | null;
  invitationId: string | null;
  targetWorkspaceId: string | null;
  targetRole: WorkspaceRole | null;
  createdAt: Date;
  decidedAt: Date | null;
  decidedByUserId: string | null;
}

export interface InvitationRow {
  id: string;
  tokenHash: Uint8Array;
  workspaceId: string;
  role: WorkspaceRole;
  status: InvitationStatus;
  note: string | null;
  createdByUserId: string;
  createdAt: Date;
  expiresAt: Date;
  redeemedByUserId: string | null;
  redeemedAt: Date | null;
  revokedAt: Date | null;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  kind: WorkspaceKind;
  status: WorkspaceStatus;
  personalOwnerId: string | null;
  createdByUserId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

export interface MemberRow {
  id: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  status: MemberStatus;
  addedByUserId: string | null;
  /** Member identity colour token for this workspace (validated id) or null = default. */
  colorToken: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DestinationRow {
  id: string;
  kind: DestinationKind;
  lineTargetId: string;
  label: string;
  status: DestinationStatus;
  workspaceId: string | null;
  userId: string | null;
  audienceSize: number | null;
  createdAt: Date;
  updatedAt: Date;
  lastEventAt: Date | null;
}

export interface DestinationGrantRow {
  id: string;
  destinationId: string;
  userId: string;
  grantedByUserId: string;
  createdAt: Date;
}

export interface AppointmentRow {
  id: string;
  workspaceId: string;
  createdByUserId: string;
  title: string;
  category: string;
  allDay: boolean;
  timeZone: string;
  startDate: string; // YYYY-MM-DD (local)
  endDate: string; // YYYY-MM-DD (local, inclusive)
  startAt: Date | null;
  endAt: Date | null;
  location: string | null;
  notes: string | null;
  visibility: AppointmentVisibility;
  status: AppointmentStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  cancelledAt: Date | null;
  cancelledByUserId: string | null;
  kind: AppointmentKind;
  seriesId: string | null;
  /** YYYY-MM-DD generated local date (stable occurrence identity). */
  occurrenceDate: string | null;
  isException: boolean;
  /** Exact decimal string "1250.00" (BILL only). */
  amount: string | null;
  currency: string | null;
  paymentStatus: PaymentStatus | null;
  paidAt: Date | null;
  paidByUserId: string | null;
}

export interface SeriesRow {
  id: string;
  workspaceId: string;
  createdByUserId: string;
  kind: AppointmentKind;
  frequency: RecurrenceFrequency;
  interval: number;
  /** 1–31, -1 = last day of month, null = start date's day (MONTHLY only). */
  monthDay: number | null;
  missingDayPolicy: 'LAST_DAY' | 'SKIP';
  endType: 'NEVER' | 'UNTIL' | 'COUNT';
  untilDate: string | null;
  occurrenceCount: number | null;
  startDate: string;
  /** Validated occurrence template (appointment content). */
  template: unknown;
  generatedThrough: string | null;
  status: SeriesStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Operational reminder row for the Activity Center (projected and redacted by the domain). */
export interface ReminderActivityRow {
  rule: ReminderRuleRow;
  bundle: AppointmentBundle;
}

export interface AppointmentAccessRow {
  id: string;
  appointmentId: string;
  userId: string;
  createdAt: Date;
}

export interface AppointmentDestinationRow {
  id: string;
  appointmentId: string;
  destinationId: string;
  contentPolicy: ContentPolicy;
  createdAt: Date;
}

export interface ReminderRuleRow {
  id: string;
  appointmentId: string;
  ruleVersion: number;
  kind: ReminderKind;
  offsetMinutes: number | null;
  dayOffset: number | null;
  localTime: string | null;
  enabled: boolean;
  position: number;
  fireAt: Date | null;
  status: ReminderStatus;
  calculatedAt: Date;
}

export interface AppointmentEventRow {
  id: string;
  appointmentId: string;
  actorUserId: string | null;
  type: AppointmentEventType;
  fields: string[] | null;
  createdAt: Date;
}

export interface AppointmentBundle {
  appointment: AppointmentRow;
  accessGrants: AppointmentAccessRow[];
  destinations: AppointmentDestinationRow[];
  reminderRules: ReminderRuleRow[];
}

export interface PreferenceRow {
  userId: string;
  defaultWorkspaceId: string | null;
  defaultReminders: unknown;
  defaultVisibility: AppointmentVisibility;
  defaultContentPolicy: ContentPolicy;
  updatedAt: Date;
}

export interface IdempotencyRow {
  id: string;
  userId: string;
  scope: string;
  key: string;
  resultId: string | null;
  createdAt: Date;
  expiresAt: Date;
}

export interface AuditRow {
  id: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  workspaceId: string | null;
  metadata: Record<string, unknown> | null;
  correlationId: string | null;
  createdAt: Date;
}

export interface WebhookEventRow {
  eventId: string;
  type: string;
  sourceType: string;
  receivedAt: Date;
  expiresAt: Date;
}

// ───────────────────────── EP03 notification engine rows

export type DeliveryStatus =
  | 'PENDING'
  | 'CLAIMED'
  | 'SENDING'
  | 'RETRY_PENDING'
  | 'ACCEPTED'
  | 'FAILED'
  | 'SUPPRESSED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'QUOTA_BLOCKED'
  | 'DELIVERY_UNCERTAIN';
export type OutboundMode = 'DISABLED' | 'DRY_RUN' | 'LIVE_TEST' | 'PRODUCTION';
export type ControlState = 'RUNNING' | 'PAUSED' | 'EMERGENCY_STOP';
export type FriendshipStatus = 'FOLLOWING' | 'BLOCKED' | 'UNKNOWN';

export interface DeliveryRow {
  id: string;
  dedupeKey: Uint8Array;
  appointmentId: string;
  workspaceId: string;
  ruleId: string;
  ruleKind: ReminderKind;
  offsetMinutes: number | null;
  dayOffset: number | null;
  localTime: string | null;
  destinationId: string;
  destinationKind: DestinationKind;
  fireAt: Date;
  expiresAt: Date;
  appointmentVersion: number;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: Date;
  leaseOwner: string | null;
  leaseUntil: Date | null;
  retryKey: string;
  maybeSent: boolean;
  estimatedCost: number | null;
  reservedCost: number;
  quotaMonth: string | null;
  mode: OutboundMode | null;
  liveSession: string | null;
  templateId: string | null;
  reasonCode: string | null;
  httpStatus: number | null;
  providerRequestId: string | null;
  createdAt: Date;
  updatedAt: Date;
  firstAttemptAt: Date | null;
  acceptedAt: Date | null;
  completedAt: Date | null;
}

export type DeliveryPatch = Partial<
  Omit<DeliveryRow, 'id' | 'dedupeKey' | 'appointmentId' | 'destinationId' | 'fireAt' | 'createdAt'>
>;

export interface AppointmentViewScope {
  viewerUserId: string;
  workspaceIds: string[];
}

export interface DeliveryQuery {
  statuses?: DeliveryStatus[];
  fireFrom?: Date;
  fireTo?: Date;
  appointmentIds?: string[];
  destinationIds?: string[];
  liveSession?: string;
  order?: 'asc' | 'desc';
  limit: number;
  offset?: number;
}

export type DeliverySuppressionScope = (
  { destinationId: string; creatorId?: string } | { creatorId: string; destinationId?: string }
) & {
  workspaceId?: string;
  destinationKind?: DestinationKind;
};

export interface ControlRow {
  id: string;
  state: ControlState;
  reason: string | null;
  changedByUserId: string | null;
  changedAt: Date | null;
  quarantineBefore: Date | null;
  version: number;
  updatedAt: Date;
}

export interface QuotaMonthRow {
  month: string;
  providerType: 'limited' | 'none' | null;
  providerLimit: number | null;
  providerUsed: number | null;
  providerReadAt: Date | null;
  reserved: number;
  committedSinceRead: number;
  committedTotal: number;
  exhaustedAt: Date | null;
  updatedAt: Date;
}

export interface HeartbeatRow {
  workerId: string;
  startedAt: Date;
  lastBeatAt: Date;
  stoppedAt: Date | null;
  mode: OutboundMode;
  version: string;
  ticks: number;
  lastTickAt: Date | null;
  lastTickMs: number | null;
  lastReconcileAt: Date | null;
  lastProviderSuccessAt: Date | null;
  lastErrorClass: string | null;
  liveTestCap: number | null;
  clockStatus?: string | null;
  clockCheckedAt?: Date | null;
  clockOffsetMs?: number | null;
  liveTestUntil: Date | null;
  liveSession: string | null;
  allowListSize: number | null;
}

/** EP05 owner-approved internal beta participant (AUD-003). removedAt set = not a member. */
export interface CohortMemberRow {
  id: string;
  cohort: string;
  userId: string;
  addedByUserId: string;
  addedAt: Date;
  removedByUserId: string | null;
  removedAt: Date | null;
  version: number;
  updatedAt: Date;
}

export type MonitorLevel = 'OK' | 'INFO' | 'WARNING' | 'CRITICAL' | 'UNKNOWN';

/** EP05 FLOW monitor: latest result per check (AUD-004). */
export interface MonitorCheckRow {
  name: string;
  level: MonitorLevel;
  detail: string;
  observedAt: Date;
  changedAt: Date;
}

export interface MonitorIncidentRow {
  id: string;
  checkName: string;
  level: MonitorLevel;
  status: 'OPEN' | 'RESOLVED';
  detail: string;
  openedAt: Date;
  lastSeenAt: Date;
  occurrences: number;
  contained: boolean;
  alertedAt: Date | null;
  resolvedAt: Date | null;
}

export interface LineFriendRow {
  id: string;
  lineUserId: string;
  status: FriendshipStatus;
  firstFollowAt: Date | null;
  lastFollowAt: Date | null;
  lastUnfollowAt: Date | null;
  lastEventAt: Date;
  displayName: string | null;
  profileObservedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A SCHEDULED reminder rule with its appointment and destinations (materialization input). */
export interface DueReminderRow {
  rule: ReminderRuleRow;
  appointment: AppointmentRow;
  destinations: AppointmentDestinationRow[];
}

/** Visibility-filtered appointment query (the ONLY way to list appointments). */
export interface AppointmentQuery {
  viewerUserId: string;
  /** Workspaces where the viewer is an ACTIVE member (resolved by the caller). */
  workspaceIds: string[];
  /** Inclusive local-date range overlap. */
  from?: string;
  to?: string;
  statuses?: AppointmentStatus[];
  categories?: string[];
  /** Case-insensitive substring match on title / location. */
  text?: string;
  order?: 'asc' | 'desc';
  limit: number;
  offset?: number;
}

export class StoreConflictError extends Error {
  constructor(public readonly constraint: string) {
    super(`conflict: ${constraint}`);
    this.name = 'StoreConflictError';
  }
}

/** The database rejected a transaction because another writer changed its snapshot. */
export class StoreTransactionConflictError extends Error {}

export interface Store {
  /** Runs fn atomically. Nested calls join the outer transaction. */
  transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T>;
  close(): Promise<void>;

  // users & identities
  findIdentityByLineUserId(
    lineUserId: string,
  ): Promise<{ identity: LineIdentityRow; user: UserRow } | null>;
  getIdentityByUserId(userId: string): Promise<LineIdentityRow | null>;
  createUserWithIdentity(user: UserRow, identity: LineIdentityRow): Promise<void>;
  updateIdentityVerifiedAt(userId: string, at: Date): Promise<void>;
  getUser(id: string, lock?: boolean): Promise<UserRow | null>;
  getUsers(ids: string[]): Promise<UserRow[]>;
  /** Conditional on authzVersion when given; bumps authzVersion when bumpAuthz. Returns updated row or null. */
  updateUser(
    id: string,
    patch: Partial<
      Pick<UserRow, 'displayName' | 'status' | 'globalRole' | 'lastLoginAt' | 'statusChangedAt'>
    >,
    opts: { now: Date; expectAuthzVersion?: number; bumpAuthz?: boolean },
  ): Promise<UserRow | null>;
  listUsers(q: {
    statuses?: UserStatus[];
    globalRoles?: GlobalRole[];
    ids?: string[];
    text?: string;
    limit: number;
    offset?: number;
  }): Promise<UserRow[]>;
  countUsers(q: { statuses?: UserStatus[]; globalRoles?: GlobalRole[] }): Promise<number>;

  // sessions
  createSession(row: SessionRow): Promise<void>;
  wasLineProofObserved(userId: string, issuedAt: Date): Promise<boolean>;
  getSessionByKeyHash(keyHash: Uint8Array): Promise<SessionRow | null>;
  touchSession(id: string, at: Date): Promise<void>;
  /** Ends an open session; returns false if it was already ended. */
  endSession(id: string, reason: SessionEndReason, at: Date): Promise<boolean>;
  endUserSessions(userId: string, reason: SessionEndReason, at: Date): Promise<number>;
  purgeSessions(endedOrExpiredBefore: Date): Promise<number>;

  // rate limiting (atomic fixed window)
  hitRateLimit(
    keyHash: Uint8Array,
    windowMs: number,
    now: Date,
  ): Promise<{ count: number; windowEnd: Date }>;
  purgeRateLimits(now: Date): Promise<number>;

  // webhook deduplication
  /** Inserts the event id; returns 'duplicate' when it already exists. */
  recordWebhookEvent(row: WebhookEventRow): Promise<'new' | 'duplicate'>;
  purgeWebhookEvents(now: Date): Promise<number>;
  /** Removes idempotency records whose window has passed. */
  purgeIdempotency(now: Date): Promise<number>;

  // access requests
  createAccessRequest(row: AccessRequestRow): Promise<void>;
  getAccessRequest(id: string): Promise<AccessRequestRow | null>;
  getOpenAccessRequest(userId: string): Promise<AccessRequestRow | null>;
  listAccessRequests(q: {
    statuses?: AccessRequestStatus[];
    userId?: string;
    limit: number;
  }): Promise<AccessRequestRow[]>;
  countAccessRequests(q: { statuses?: AccessRequestStatus[] }): Promise<number>;
  /** PENDING → status, atomically. Returns false if it was no longer PENDING. */
  decideAccessRequest(
    id: string,
    status: Exclude<AccessRequestStatus, 'PENDING'>,
    by: string | null,
    at: Date,
  ): Promise<boolean>;

  // invitations
  createInvitation(row: InvitationRow): Promise<void>;
  getInvitation(id: string): Promise<InvitationRow | null>;
  getInvitationByTokenHash(hash: Uint8Array): Promise<InvitationRow | null>;
  listInvitations(q: { workspaceId?: string; limit: number }): Promise<InvitationRow[]>;
  /** ACTIVE and not expired → REDEEMED by userId, atomically (single use). */
  redeemInvitation(id: string, userId: string, now: Date): Promise<boolean>;
  revokeInvitation(id: string, now: Date): Promise<boolean>;

  // workspaces & members
  createWorkspace(row: WorkspaceRow): Promise<void>;
  getWorkspace(id: string): Promise<WorkspaceRow | null>;
  getPersonalWorkspace(userId: string): Promise<WorkspaceRow | null>;
  listWorkspaces(q: {
    ids?: string[];
    statuses?: WorkspaceStatus[];
    limit: number;
  }): Promise<WorkspaceRow[]>;
  /** Optimistic: only when version matches; increments version. */
  updateWorkspace(
    id: string,
    expectedVersion: number,
    patch: Partial<Pick<WorkspaceRow, 'name' | 'kind' | 'status' | 'archivedAt'>>,
    now: Date,
  ): Promise<WorkspaceRow | null>;
  /** Insert, or reactivate/update an existing (workspace,user) row. */
  upsertMember(row: MemberRow): Promise<MemberRow>;
  getMember(workspaceId: string, userId: string): Promise<MemberRow | null>;
  listMembers(workspaceId: string, statuses?: MemberStatus[]): Promise<MemberRow[]>;
  listMembershipsForUser(userId: string, statuses?: MemberStatus[]): Promise<MemberRow[]>;
  updateMember(
    workspaceId: string,
    userId: string,
    patch: Partial<Pick<MemberRow, 'role' | 'status' | 'colorToken'>>,
    now: Date,
  ): Promise<MemberRow | null>;
  countWorkspaces(q: { statuses?: WorkspaceStatus[]; kinds?: WorkspaceKind[] }): Promise<number>;

  // destinations
  getDestination(id: string, lock?: boolean): Promise<DestinationRow | null>;
  getDestinationByTarget(lineTargetId: string, lock?: boolean): Promise<DestinationRow | null>;
  getPrivateDestination(userId: string): Promise<DestinationRow | null>;
  createDestination(row: DestinationRow): Promise<void>;
  updateDestination(
    id: string,
    patch: Partial<
      Pick<DestinationRow, 'label' | 'status' | 'workspaceId' | 'audienceSize' | 'lastEventAt'>
    >,
    now: Date,
  ): Promise<DestinationRow | null>;
  listDestinations(q: {
    ids?: string[];
    statuses?: DestinationStatus[];
    kinds?: DestinationKind[];
    workspaceIds?: string[];
    limit: number;
  }): Promise<DestinationRow[]>;
  createDestinationGrant(row: DestinationGrantRow): Promise<void>;
  deleteDestinationGrant(destinationId: string, userId: string): Promise<boolean>;
  listDestinationGrants(q: {
    destinationId?: string;
    userId?: string;
  }): Promise<DestinationGrantRow[]>;

  // appointments
  createAppointment(bundle: AppointmentBundle): Promise<void>;
  getAppointment(id: string): Promise<AppointmentBundle | null>;
  /**
   * Optimistic update: replaces the appointment row (version must equal expectedVersion,
   * stored version becomes expectedVersion + 1) and, when provided, replaces the related sets.
   */
  updateAppointment(
    id: string,
    expectedVersion: number,
    next: {
      appointment: AppointmentRow;
      accessGrants?: AppointmentAccessRow[];
      destinations?: AppointmentDestinationRow[];
      reminderRules?: ReminderRuleRow[];
    },
  ): Promise<boolean>;
  listAppointments(q: AppointmentQuery): Promise<AppointmentRow[]>;
  getAppointmentBundles(ids: string[]): Promise<AppointmentBundle[]>;
  appendAppointmentEvent(row: AppointmentEventRow): Promise<void>;
  listAppointmentEvents(appointmentId: string, limit: number): Promise<AppointmentEventRow[]>;
  /** Bulk insert of generated occurrences (one statement per table). */
  createAppointments(bundles: AppointmentBundle[]): Promise<void>;
  appendAppointmentEvents(rows: AppointmentEventRow[]): Promise<void>;
  /** Hard-deletes derived occurrences (children cascade). Only for untouched generated rows. */
  deleteAppointments(ids: string[]): Promise<number>;
  /** Every occurrence of a series (all statuses) with occurrenceDate ≥ fromDate when given. */
  listSeriesOccurrences(seriesId: string, fromDate?: string): Promise<AppointmentBundle[]>;
  /** Re-points occurrences to another series (FUTURE split). */
  moveOccurrences(ids: string[], seriesId: string): Promise<number>;

  // recurring series
  createSeries(row: SeriesRow): Promise<void>;
  getSeries(id: string): Promise<SeriesRow | null>;
  /** Optimistic on version; increments it. */
  updateSeries(
    id: string,
    expectedVersion: number,
    patch: Partial<
      Omit<SeriesRow, 'id' | 'version' | 'createdAt' | 'createdByUserId' | 'workspaceId'>
    >,
    now: Date,
  ): Promise<SeriesRow | null>;
  /** ACTIVE series whose materialization stops before `before` (horizon extension). */
  listSeriesNeedingExtension(before: string, limit: number): Promise<SeriesRow[]>;

  // operations (Platform Administration Center; callers redact)
  visibleAppointmentIds(scope: AppointmentViewScope): Promise<string[]>;
  listReminderActivity(q: {
    scope?: AppointmentViewScope;
    fireFrom: Date;
    fireTo: Date;
    statuses?: ReminderStatus[];
    workspaceIds?: string[];
    limit: number;
    offset?: number;
  }): Promise<ReminderActivityRow[]>;
  countReminderRules(q: {
    scope?: AppointmentViewScope;
    statuses?: ReminderStatus[];
    fireFrom?: Date;
    fireTo?: Date;
  }): Promise<Partial<Record<ReminderStatus, number>>>;
  countAudit(q: { since: Date; excludeResourceTypes?: string[] }): Promise<number>;
  listIdentities(userIds: string[]): Promise<LineIdentityRow[]>;
  countOpenSessions(userId: string, now: Date): Promise<number>;

  // ───────── EP03 notification engine
  /** SCHEDULED rules with fireAt in [fireFrom, fireTo], earliest first (bounded). */
  listDueReminders(q: {
    scope?: AppointmentViewScope;
    fireFrom: Date;
    fireTo: Date;
    /** Keyset cursor: rows strictly after (fireAt, id). */
    after?: { fireAt: Date; id: string };
    limit: number;
  }): Promise<DueReminderRow[]>;
  /** Inserts deliveries, silently skipping rows whose dedupeKey already exists. Returns inserted. */
  insertDeliveries(rows: DeliveryRow[]): Promise<number>;
  lockDeliveryContext(
    appointmentId: string,
    workspaceId: string,
    destinationId: string,
  ): Promise<void>;
  getDelivery(id: string, lock?: boolean): Promise<DeliveryRow | null>;
  listDeliveries(q: DeliveryQuery): Promise<DeliveryRow[]>;
  suppressDeliveries(scope: DeliverySuppressionScope, reason: string, now: Date): Promise<number>;
  countDeliveries(
    q: Omit<DeliveryQuery, 'limit' | 'offset' | 'order'> & { dueBefore?: Date },
  ): Promise<Partial<Record<DeliveryStatus, number>>>;
  /** Oldest nextAttemptAt among PENDING/RETRY_PENDING rows due before `now`. */
  oldestDue(now: Date, appointmentIds?: string[]): Promise<Date | null>;
  /**
   * Atomically claims up to `limit` due PENDING/RETRY_PENDING deliveries (MariaDB:
   * SELECT … FOR UPDATE SKIP LOCKED + conditional update). Two workers never claim one row.
   */
  claimDeliveries(q: {
    now: Date;
    limit: number;
    workerId: string;
    leaseUntil: Date;
  }): Promise<DeliveryRow[]>;
  /** Conditional update: applies only when the row still has one of `expect.statuses` (and lease owner). */
  updateDelivery(
    id: string,
    expect: { statuses: DeliveryStatus[]; leaseOwner?: string | null },
    patch: DeliveryPatch,
  ): Promise<DeliveryRow | null>;
  /** Sum of estimatedCost for deliveries of a live-test session in the given statuses. */
  sumLiveSessionCost(
    liveSession: string,
    statuses: DeliveryStatus[],
    excludeId?: string,
  ): Promise<number>;
  sumDeliveryCost(q: {
    statuses: DeliveryStatus[];
    since: Date;
    appointmentIds?: string[];
    includeAmbiguousRetries?: boolean;
  }): Promise<{ jobs: number; cost: number }>;
  lastAcceptedAt(appointmentIds?: string[]): Promise<Date | null>;
  /**
   * EP05 durable breakers: deliveries in `statuses` that reached (or may have reached) LINE —
   * attempts > 0 in a sending mode (LIVE_TEST / PRODUCTION) — last updated at or after `since`.
   */
  countSendOutcomes(q: { statuses: DeliveryStatus[]; since: Date }): Promise<number>;

  // EP05 internal beta cohort (owner-approved; never filled automatically)
  getCohortMember(cohort: string, userId: string, lock?: boolean): Promise<CohortMemberRow | null>;
  listCohortMembers(q: {
    cohort?: string;
    userId?: string;
    activeOnly?: boolean;
    limit: number;
  }): Promise<CohortMemberRow[]>;
  countActiveCohortMembers(cohort: string): Promise<number>;
  insertCohortMember(row: CohortMemberRow): Promise<void>;
  /** Optimistic on version; increments it. */
  updateCohortMember(
    id: string,
    expectedVersion: number,
    patch: Partial<
      Pick<
        CohortMemberRow,
        'addedByUserId' | 'addedAt' | 'removedByUserId' | 'removedAt' | 'updatedAt'
      >
    >,
  ): Promise<CohortMemberRow | null>;

  // EP05 FLOW monitor (AUD-004)
  listMonitorChecks(): Promise<MonitorCheckRow[]>;
  upsertMonitorCheck(row: MonitorCheckRow): Promise<void>;
  getOpenIncident(checkName: string): Promise<MonitorIncidentRow | null>;
  insertIncident(row: MonitorIncidentRow): Promise<void>;
  updateIncident(
    id: string,
    patch: Partial<Omit<MonitorIncidentRow, 'id' | 'checkName' | 'openedAt'>>,
  ): Promise<void>;
  listIncidents(q: { status?: 'OPEN' | 'RESOLVED'; limit: number }): Promise<MonitorIncidentRow[]>;

  getControl(lock?: boolean): Promise<ControlRow | null>;
  /** Creates the control row when missing (idempotent); returns the current row. */
  ensureControl(row: ControlRow): Promise<ControlRow>;
  /** Optimistic on version; increments it. */
  updateControl(
    expectedVersion: number,
    patch: Partial<Omit<ControlRow, 'id' | 'version'>>,
  ): Promise<ControlRow | null>;

  /** Row-locks (FOR UPDATE inside a transaction) and returns the month ledger, creating it when missing. */
  lockQuotaMonth(month: string, now: Date): Promise<QuotaMonthRow>;
  getQuotaMonth(month: string): Promise<QuotaMonthRow | null>;
  updateQuotaMonth(month: string, patch: Partial<Omit<QuotaMonthRow, 'month'>>): Promise<void>;

  upsertHeartbeat(row: HeartbeatRow): Promise<void>;
  listHeartbeats(q: { since: Date; limit: number }): Promise<HeartbeatRow[]>;

  getLineFriend(lineUserId: string, lock?: boolean): Promise<LineFriendRow | null>;
  upsertLineFriend(row: LineFriendRow): Promise<void>;
  updateLineFriendProfile(
    lineUserId: string,
    eventAt: Date,
    name: string,
    observedAt: Date,
  ): Promise<void>;
  listLineFriends(q: {
    lineUserIds?: string[];
    statuses?: FriendshipStatus[];
    limit: number;
    offset?: number;
  }): Promise<LineFriendRow[]>;
  countLineFriends(): Promise<Partial<Record<FriendshipStatus, number>>>;
  /** Webhook health: newest receivedAt and count since `since`. */
  webhookStats(since: Date): Promise<{ lastEventAt: Date | null; count: number }>;

  // idempotency
  getIdempotency(userId: string, scope: string, key: string): Promise<IdempotencyRow | null>;
  /** Throws StoreConflictError('idempotency') when the key exists. */
  createIdempotency(row: IdempotencyRow): Promise<void>;

  // preferences
  getPreference(userId: string): Promise<PreferenceRow | null>;
  upsertPreference(row: PreferenceRow): Promise<void>;

  // audit
  appendAudit(row: AuditRow): Promise<void>;
  listAudit(q: {
    workspaceId?: string;
    resourceTypes?: string[];
    excludeResourceTypes?: string[];
    limit: number;
    offset?: number;
  }): Promise<AuditRow[]>;
}
