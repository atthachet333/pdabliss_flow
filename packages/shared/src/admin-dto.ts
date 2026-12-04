/**
 * Platform Administration Center contracts (EP02 consolidated + EP03, /admin).
 *
 * Truthfulness rules shared by API and UI:
 *  - `measured` values come from FLOW's own database or a live LINE read.
 *  - `unavailable` = the source exists but could not be read now (never shown as zero).
 *  - `stale` = last successful value shown, the latest read failed or is too old.
 *  - `not-configured` = the integration is not configured on this computer.
 *  - `disabled` = deliberately switched off (e.g. outbound mode DISABLED).
 *  - `not-enabled` = the capability does not exist for this account / episode; the UI explains it.
 *  - Zero is a valid measured value, never a placeholder.
 *  - No DTO here carries appointment titles, notes, locations, bill amounts, raw LINE ids or
 *    creator identities except where explicitly stated (titles with content access).
 */
import type {
  ControlState,
  DeliveryReason,
  DeliveryStatus,
  OutboundMode,
  SallyTemplateId,
} from './notifications.js';
import type { ReminderRuleStatus } from './reminder-rules.js';

export type MetricStatus =
  'measured' | 'unavailable' | 'stale' | 'not-configured' | 'disabled' | 'not-enabled';

export interface MetricDto {
  status: MetricStatus;
  value: number | null;
  /** Secondary measured value (e.g. quota limit) when relevant. */
  total?: number | null;
  /** Authorized detail route this card opens (filters included). */
  to: string;
  noteTh?: string;
  /** ISO instant the value describes (data timestamp), when not "now". */
  asOf?: string | null;
  /** Where the value comes from. */
  source?: 'flow' | 'line' | 'worker';
}

export const ADMIN_METRIC_KEYS = [
  'usersTotal',
  'requestsPending',
  'usersActive',
  'usersRestricted',
  'workspaces',
  'groupsPending',
  'groupsRegistered',
  'remindersCalculated',
  'deliveriesPending',
  'deliveriesRetry',
  'deliveriesAccepted',
  'notificationFailures',
  'deliveriesSuppressed',
  'deliveriesExpired',
  'quota',
  'followers',
  'friends',
  'worker',
  'health',
  'audit24h',
] as const;
export type AdminMetricKey = (typeof ADMIN_METRIC_KEYS)[number];

export interface AdminOverviewDto {
  generatedAt: string;
  ownerOnly: boolean;
  metrics: Partial<Record<AdminMetricKey, MetricDto>>;
}

// ───────────────────────── quota

export interface QuotaReservationsDto {
  status: 'measured' | 'unavailable';
  /** FLOW in-flight reservations (estimated billable recipients). */
  reserved: number | null;
  /** FLOW-accepted (or uncertain) cost since the last provider read, assumed not yet counted. */
  committedSinceRead: number | null;
  /** Conservative messages FLOW may still send (null = unlimited or unknown). */
  available: number | null;
  /** Whether a new billable dispatch would currently be allowed, and why not. */
  dispatch: 'allowed' | 'quota-exhausted' | 'quota-unavailable' | 'quota-stale';
  safetyReserve: number;
}

export interface QuotaFlowLogDto {
  status: 'measured' | 'unavailable';
  month: string | null;
  /** Deliveries LINE accepted this month (jobs), and their estimated recipient cost. */
  acceptedJobs: number;
  acceptedCost: number;
  uncertainJobs: number;
  uncertainCost: number;
  quotaBlockedJobs: number;
}

export interface QuotaDto {
  status: 'available' | 'stale' | 'not-configured' | 'unavailable';
  type: 'limited' | 'unlimited' | null;
  limit: number | null;
  used: number | null;
  remaining: number | null;
  percent: number | null;
  /** Reporting month (Asia/Bangkok, YYYY-MM) of the values shown. */
  month: string | null;
  lastSuccessAt: string | null;
  checkedAt: string;
  errorKind: string | null;
  /** 70 / 90 / 100 when reached (owner-platform warning only; never sends a message). */
  warningLevel: number | null;
  reservations: QuotaReservationsDto;
  flowLog: QuotaFlowLogDto;
}

// ───────────────────────── LINE friends

export type FriendshipState = 'friend' | 'blocked' | 'unknown';

export interface FriendRowDto {
  userId: string;
  displayName: string;
  maskedLineId: string;
  /** When FLOW first saw this verified LINE identity (sign-in), not a friendship date. */
  firstObservedAt: string;
  /** Last server-side LINE login verification, not a friendship check. */
  lastVerifiedAt: string;
  /** From signed follow/unfollow events; 'unknown' when FLOW has no evidence. */
  friendship: FriendshipState;
  lastFollowAt: string | null;
  lastUnfollowAt: string | null;
  flowStatus: 'NEW' | 'PENDING' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED' | 'REVOKED';
}

/** A LINE user identified through a signed follow/unfollow event without a FLOW account. */
export interface KnownFriendDto {
  maskedLineId: string;
  /** LINE profile display name at the last profile read (not a verified identity). */
  lineDisplayName: string | null;
  friendship: FriendshipState;
  firstFollowAt: string | null;
  lastFollowAt: string | null;
  lastUnfollowAt: string | null;
  profileObservedAt: string | null;
}

export interface FriendsDto {
  aggregate: {
    status: MetricStatus;
    followers: number | null;
    targetedReaches: number | null;
    blocks: number | null;
    /** LINE reporting date (YYYY-MM-DD, UTC+9), usually yesterday. */
    date: string | null;
    noteTh: string;
  };
  registry: {
    status: MetricStatus;
    coverageTh: string;
    following: number;
    blocked: number;
    /** Whether LINE allows listing every follower id for this OA (verified/premium only). */
    followerIdListing: 'not-available' | 'unknown';
  };
  accounts: { registered: number; approved: number; pending: number };
  items: FriendRowDto[];
  /** Identified through events but not linked to a FLOW account (first 50). */
  unlinked: KnownFriendDto[];
  unlinkedCount: number;
  hasMore: boolean;
  limit: number;
  offset: number;
}

// ───────────────────────── Activity Center / deliveries

export interface DeliveryBriefDto {
  status: DeliveryStatus | 'NOT_QUEUED';
  attempts: number;
  reason: DeliveryReason | string | null;
}

export interface ActivityItemDto {
  /** ISO instant; for redacted rows truncated to the hour (`precision: 'hour'`). */
  fireAt: string;
  precision: 'minute' | 'hour';
  reminderKind: 'CALENDAR' | 'RELATIVE';
  status: ReminderRuleStatus;
  workspace: {
    id: string | null;
    name: string;
    kind: 'PERSONAL' | 'FAMILY' | 'COMPANY' | 'CUSTOM';
  };
  destinations: { kind: 'PRIVATE_USER' | 'GROUP'; label: string | null }[];
  /** null when redacted (the pattern could reveal private content). */
  recurring: boolean | null;
  itemKind: 'EVENT' | 'BILL' | null;
  /** Only when the viewer already has content access to the appointment. */
  title: string | null;
  redacted: boolean;
  /** One entry per destination (same order). Acceptance is not a read receipt. */
  delivery: DeliveryBriefDto[];
}

export interface ActivityDto {
  from: string;
  to: string;
  items: ActivityItemDto[];
  totals: Partial<Record<ReminderRuleStatus, number>>;
  hasMore: boolean;
  limit: number;
  offset: number;
}

export interface DeliveryItemDto {
  id: string;
  fireAt: string;
  precision: 'minute' | 'hour';
  status: DeliveryStatus;
  reason: string | null;
  attempts: number;
  destinationKind: 'PRIVATE_USER' | 'GROUP';
  destinationLabel: string | null;
  templateId: SallyTemplateId | null;
  mode: OutboundMode | null;
  estimatedCost: number | null;
  httpStatus: number | null;
  firstAttemptAt: string | null;
  acceptedAt: string | null;
  completedAt: string | null;
  workspace: {
    id: string | null;
    name: string;
    kind: 'PERSONAL' | 'FAMILY' | 'COMPANY' | 'CUSTOM';
  };
  itemKind: 'EVENT' | 'BILL' | null;
  title: string | null;
  redacted: boolean;
}

export interface DeliveryListDto {
  items: DeliveryItemDto[];
  totals: Partial<Record<DeliveryStatus, number>>;
  hasMore: boolean;
  limit: number;
  offset: number;
}

// ───────────────────────── worker / engine / health

export interface WorkerStateDto {
  status: 'running' | 'stale' | 'not-running';
  instances: number;
  startedAt: string | null;
  lastBeatAt: string | null;
  uptimeSeconds: number | null;
  mode: OutboundMode | null;
  version: string | null;
  lastTickAt: string | null;
  lastTickMs: number | null;
  lastReconcileAt: string | null;
  lastProviderSuccessAt: string | null;
  lastErrorClass: string | null;
  clock: {
    status: 'healthy' | 'degraded' | 'unavailable' | 'stale' | 'not-configured' | 'unknown';
    checkedAt: string | null;
    offsetMs: number | null;
    ageSeconds: number | null;
    safeToDispatch: boolean;
  };
  liveTest: { cap: number; used: number; until: string | null; allowList: number } | null;
}

export interface HealthDto {
  checkedAt: string;
  api: { status: 'ok'; version: string; uptimeSeconds: number };
  database: { status: 'ok' | 'unavailable'; latencyMs: number | null };
  line: {
    login: 'configured' | 'not-configured';
    messagingRead: 'configured' | 'not-configured';
    webhook: 'configured' | 'not-configured';
    /** Outbound mode reported by a running worker; 'unknown' when no worker is running. */
    outbound: OutboundMode | 'unknown';
  };
  worker: WorkerStateDto;
  notificationEngine: {
    control: ControlState | 'unknown';
    queueDepth: number | null;
    dueNow: number | null;
    oldestDueAgeSeconds: number | null;
    retryPending: number | null;
    lastAcceptedAt: string | null;
  };
  webhook: { lastEventAt: string | null; events24h: number };
  quotaFreshness: { lastReadAt: string | null; ageSeconds: number | null };
}

export interface NotificationControlDto {
  state: ControlState;
  reasonTh: string | null;
  changedAt: string | null;
  changedBy: string | null;
  version: number;
  /** EP02-era records (created before this instant) are never delivered. */
  quarantineBefore: string | null;
}

export interface NotificationOverviewDto {
  engine: WorkerStateDto['status'];
  outboundMode: OutboundMode | 'unknown';
  control: NotificationControlDto;
  /** Controls are real and enforced by the worker (persisted, audited, recent-auth). */
  controls: { pause: boolean; resume: boolean; emergencyStop: boolean };
  worker: WorkerStateDto;
  queue: Partial<Record<DeliveryStatus, number>>;
  dueNow: number;
  oldestDueAgeSeconds: number | null;
  calculated: Partial<Record<ReminderRuleStatus, number>>;
  next7Days: number;
}

export interface NotificationPlanItemDto {
  fireAt: string;
  precision: 'minute' | 'hour';
  destinationKind: 'PRIVATE_USER' | 'GROUP';
  /** null for redacted rows (the template could reveal the item kind). */
  templateId: SallyTemplateId | null;
  eligible: boolean;
  reason: string | null;
  estimatedCost: number | null;
  title: string | null;
  redacted: boolean;
}

export interface NotificationPlanDto {
  generatedAt: string;
  windowHours: number;
  items: NotificationPlanItemDto[];
  eligible: number;
  estimatedCost: number;
  unknownCost: number;
  byReason: Record<string, number>;
}

// ───────────────────────── EP05 internal beta cohort and FLOW monitor (audit remediation)

/** PRODUCTION approval label: lowercase letters, digits and hyphens. */
export const PRODUCTION_LABEL_RE = /^[a-z0-9][a-z0-9-]{2,23}$/;

export interface CohortMemberDto {
  userId: string;
  displayName: string;
  userStatus: string;
  /** The participant has an ACTIVE private Sally chat (reminders can reach them). */
  privateChat: boolean;
  addedAt: string;
}

export interface CohortCandidateDto {
  userId: string;
  displayName: string;
  privateChat: boolean;
}

export interface CohortDto {
  /** The approval label shown (the running PRODUCTION worker's, or the one requested). */
  label: string | null;
  /** Label reported by a running PRODUCTION worker, if any. */
  productionLabel: string | null;
  limit: number;
  members: CohortMemberDto[];
  /** ACTIVE users who are not members (owner choice; nobody is added automatically). */
  candidates: CohortCandidateDto[];
}

export type MonitorLevelDto = 'OK' | 'INFO' | 'WARNING' | 'CRITICAL' | 'UNKNOWN';

export interface MonitorCheckDto {
  name: string;
  level: MonitorLevelDto;
  detail: string;
  observedAt: string;
}

export interface MonitorIncidentDto {
  id: string;
  check: string;
  level: MonitorLevelDto;
  status: 'OPEN' | 'RESOLVED';
  detail: string;
  openedAt: string;
  lastSeenAt: string;
  occurrences: number;
  contained: boolean;
  resolvedAt: string | null;
}

export interface MonitorStatusDto {
  /** Overall: worst open level; UNKNOWN when the monitor has never run or stopped running. */
  level: MonitorLevelDto;
  lastRunAt: string | null;
  /** The scheduled monitor has not reported within its expected interval. */
  stale: boolean;
  checks: MonitorCheckDto[];
  incidents: MonitorIncidentDto[];
}
