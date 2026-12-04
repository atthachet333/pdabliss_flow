/**
 * EP03 notification engine contracts (pure, no I/O). Shared by the API (admin read models,
 * reconciliation), the worker (dispatch) and the web app (status labels).
 *
 * Vocabulary (docs/EP03-NOTIFICATION-ARCHITECTURE.md):
 *  - A *delivery* is one reminder instant × one LINE destination. Its identity is
 *    (appointment, destination, fireAt) — not the reminder-rule row, which EP02 replaces on
 *    every edit — so an unrelated edit can never create a second delivery for the same
 *    instant, and a reschedule (new fireAt) naturally supersedes the old one.
 *  - ACCEPTED means the LINE platform accepted the push request (HTTP 200 or 409 for a retry
 *    key already accepted). It is NOT a read receipt and not proof of display.
 *  - DELIVERY_UNCERTAIN means a request may have reached LINE but FLOW could not confirm the
 *    outcome and could not safely retry (e.g. the reminder became stale). Never resent.
 */

export const DELIVERY_STATUSES = [
  'PENDING',
  'CLAIMED',
  'SENDING',
  'RETRY_PENDING',
  'ACCEPTED',
  'FAILED',
  'SUPPRESSED',
  'CANCELLED',
  'EXPIRED',
  'QUOTA_BLOCKED',
  'DELIVERY_UNCERTAIN',
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
export const DELIVERY_STATUS_GROUPS = {
  IN_PROGRESS: ['PENDING', 'CLAIMED', 'SENDING'],
  NEEDS_REVIEW: ['FAILED', 'DELIVERY_UNCERTAIN'],
  NOT_SENT: ['SUPPRESSED', 'CANCELLED', 'QUOTA_BLOCKED'],
} as const satisfies Record<string, readonly DeliveryStatus[]>;
export type DeliveryStatusGroup = keyof typeof DELIVERY_STATUS_GROUPS;
export const DELIVERY_STATUS_GROUP_LABEL_TH: Record<DeliveryStatusGroup, string> = {
  IN_PROGRESS: 'รอส่งหรือกำลังส่ง',
  NEEDS_REVIEW: 'ส่งไม่สำเร็จหรือไม่ทราบผล',
  NOT_SENT: 'ระงับ ยกเลิก หรือติดโควตา',
};

export const ACTIVE_DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  'PENDING',
  'CLAIMED',
  'SENDING',
  'RETRY_PENDING',
];
export const TERMINAL_DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  'ACCEPTED',
  'FAILED',
  'SUPPRESSED',
  'CANCELLED',
  'EXPIRED',
  'QUOTA_BLOCKED',
  'DELIVERY_UNCERTAIN',
];

export function isTerminalDelivery(s: DeliveryStatus): boolean {
  return TERMINAL_DELIVERY_STATUSES.includes(s);
}

/** Safe, content-free reason codes recorded on deliveries (never message text or ids). */
export const DELIVERY_REASONS = [
  // eligibility (shared reminderEligibility + EP03 send-time checks)
  'delivery-paused',
  'emergency-stop',
  'rule-not-scheduled',
  'superseded',
  'not-due',
  'stale',
  'appointment-cancelled',
  'appointment-missing',
  'bill-paid',
  'creator-inactive',
  'creator-not-member',
  'workspace-inactive',
  'destination-inactive',
  'destination-detached',
  'destination-not-authorized',
  'private-content-to-group',
  'recipient-inactive',
  'recipient-cannot-view',
  'recipient-unfollowed',
  'synthetic-quarantine',
  // outbound mode
  'outbound-disabled',
  'dry-run',
  'not-in-allow-list',
  'live-test-window-closed',
  'live-test-cap-reached',
  'production-not-enabled',
  // EP05 production sending limits (FLOW's own budget and circuit breaker)
  'production-window-closed',
  'production-budget-reached',
  'production-rate-limit',
  // EP05 internal beta: PRODUCTION sends only to the owner-approved cohort
  'not-in-beta-cohort',
  'beta-cohort-over-limit',
  // quota
  'quota-exhausted',
  'quota-unavailable',
  'quota-stale',
  'group-cost-unknown',
  'group-cost-changed',
  'authorization-changed',
  'group-not-enabled',
  // provider / transport
  'provider-rejected',
  'provider-unauthorized',
  'provider-rate-limited',
  'provider-monthly-limit',
  'provider-server-error',
  'provider-timeout',
  'provider-network',
  'provider-invalid-response',
  'template-invalid',
  'lease-expired',
  'retry-exhausted',
  'retry-key-expired',
] as const;
export type DeliveryReason = (typeof DELIVERY_REASONS)[number];

/**
 * Outbound execution modes (fail closed). PRODUCTION (EP05) sends to every authorized private
 * chat, but only with a target-bound owner approval, an approval expiry, a monthly FLOW budget,
 * a LINE quota reserve and hourly/daily circuit breakers; groups stay disabled in code.
 */
export const OUTBOUND_MODES = ['DISABLED', 'DRY_RUN', 'LIVE_TEST', 'PRODUCTION'] as const;
export type OutboundMode = (typeof OUTBOUND_MODES)[number];

export const CONTROL_STATES = ['RUNNING', 'PAUSED', 'EMERGENCY_STOP'] as const;
export type ControlState = (typeof CONTROL_STATES)[number];

/** Default hard cap of estimated billable recipient messages per approved live-test session. */
export const LIVE_TEST_DEFAULT_CAP = 5;
export const LIVE_TEST_MAX_CAP = 20;
/** A live-test window can never be opened for longer than this. */
export const LIVE_TEST_MAX_WINDOW_MS = 12 * 3_600_000;

/**
 * EP05 PRODUCTION limits. Monthly budget = FLOW's own cap of billable recipient messages per
 * quota month (≤ the LINE free plan); reserve = LINE quota units never spent; the hourly and daily
 * limits are circuit breakers: reaching one sets EMERGENCY_STOP (owner review before resume).
 */
export const PRODUCTION_LIMITS = {
  monthlyBudget: { min: 1, max: 300, default: 150 },
  safetyReserve: { min: 0, max: 150, default: 30 },
  hourlyLimit: { min: 1, max: 100, default: 20 },
  dailyLimit: { min: 1, max: 300, default: 60 },
  /** An approval expires; renewing it is an explicit owner decision. */
  maxApprovalDays: 120,
  /** Owner-approved internal beta participants per approval label (AUD-003). */
  maxCohort: 5,
} as const;

/**
 * EP05 durable circuit breakers (AUD-002). Counted from delivery rows in the database, so tick
 * boundaries, restarts, several workers and approval label changes cannot reset them. The window
 * never reaches back before the owner's last resume (the review resets the count).
 *  - any DELIVERY_UNCERTAIN since the last resume → EMERGENCY_STOP
 *  - FAILED deliveries that reached LINE: `failedTrip` within `failedWindowMs` → EMERGENCY_STOP
 */
export const PRODUCTION_BREAKERS = {
  failedTrip: 3,
  failedWindowMs: 60 * 60_000,
} as const;

/** LINE: a retry key is valid for 24 hours after the first request. FLOW stays well inside. */
export const RETRY_KEY_VALIDITY_MS = 23 * 3_600_000;

/** Stable delivery identity input (hashed with SHA-256 by the store layer). */
export function deliveryIdentity(appointmentId: string, destinationId: string, fireAt: Date) {
  return `v1|${appointmentId}|${destinationId}|${fireAt.toISOString()}`;
}

// ───────────────────────── retry policy

export interface RetryPolicyOptions {
  baseMs: number;
  maxMs: number;
  maxAttempts: number;
  /** 0 … 1: share of the delay that is randomized (full jitter on that share). */
  jitter: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicyOptions = {
  baseMs: 15_000,
  maxMs: 120_000,
  maxAttempts: 4,
  jitter: 0.3,
};

/**
 * Next attempt time after `attempts` attempts, or null when no further attempt is allowed
 * (attempt budget spent, or the next attempt would land after `deadline`). `retryAfterMs`
 * from the provider wins when larger. `random` is injectable for deterministic tests.
 */
export function nextRetryAt(
  attempts: number,
  now: Date,
  deadline: Date,
  opts: RetryPolicyOptions = DEFAULT_RETRY_POLICY,
  retryAfterMs: number | null = null,
  random: () => number = Math.random,
): Date | null {
  if (attempts >= opts.maxAttempts) return null;
  const exp = Math.min(opts.baseMs * 2 ** Math.max(0, attempts - 1), opts.maxMs);
  const fixed = exp * (1 - opts.jitter);
  const jittered = fixed + exp * opts.jitter * Math.min(Math.max(random(), 0), 1);
  const delay = Math.max(jittered, retryAfterMs ?? 0);
  const at = new Date(now.getTime() + Math.round(delay));
  return at.getTime() > deadline.getTime() ? null : at;
}

// ───────────────────────── quota

export interface QuotaLedger {
  /** null = unlimited ('none') or unknown when providerType is null. */
  providerLimit: number | null;
  providerType: 'limited' | 'none' | null;
  providerUsed: number | null;
  providerReadAt: Date | null;
  /** FLOW in-flight reservations (SENDING). */
  reserved: number;
  /** FLOW accepted/uncertain cost not yet assumed to be reflected in providerUsed. */
  committedSinceRead: number;
  exhaustedAt: Date | null;
}

export type QuotaDecision =
  | { ok: true; available: number | null }
  | {
      ok: false;
      reason: 'quota-exhausted' | 'quota-unavailable' | 'quota-stale';
      available: number | null;
    };

export const QUOTA_MAX_AGE_MS = 15 * 60_000;
export const QUOTA_WARNING_THRESHOLDS = [70, 90, 100] as const;

/** Conservative availability: provider usage + FLOW commits since the read + reservations. */
export function quotaAvailable(l: QuotaLedger, safetyReserve: number): number | null {
  if (l.providerType === 'none') return null;
  if (l.providerLimit === null || l.providerUsed === null) return 0;
  return Math.max(
    0,
    l.providerLimit - l.providerUsed - l.committedSinceRead - l.reserved - safetyReserve,
  );
}

/** Fail closed: unknown, stale or exhausted quota blocks billable dispatch. */
export function decideQuota(
  l: QuotaLedger | null,
  cost: number,
  now: Date,
  opts: { maxAgeMs?: number; safetyReserve?: number } = {},
): QuotaDecision {
  if (!l || l.providerReadAt === null || l.providerType === null)
    return { ok: false, reason: 'quota-unavailable', available: null };
  if (now.getTime() - l.providerReadAt.getTime() > (opts.maxAgeMs ?? QUOTA_MAX_AGE_MS))
    return { ok: false, reason: 'quota-stale', available: null };
  if (l.exhaustedAt) return { ok: false, reason: 'quota-exhausted', available: 0 };
  const available = quotaAvailable(l, opts.safetyReserve ?? 0);
  if (available === null) return { ok: true, available: null };
  if (cost > available) return { ok: false, reason: 'quota-exhausted', available };
  return { ok: true, available };
}

/** Highest warning threshold reached (70 / 90 / 100) or null. */
export function quotaWarningLevel(used: number | null, limit: number | null): number | null {
  if (used === null || limit === null || limit <= 0) return null;
  const pct = (used / limit) * 100;
  let level: number | null = null;
  for (const t of QUOTA_WARNING_THRESHOLDS) if (pct >= t) level = t;
  return level;
}

/** Bangkok month key "YYYY-MM" used for FLOW's ledger rows. */
export function quotaMonthKey(now: Date): string {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  return `${p.find((x) => x.type === 'year')?.value}-${p.find((x) => x.type === 'month')?.value}`;
}

// ───────────────────────── reminder template family (RD07)

export const SALLY_TEMPLATE_IDS = [
  'previous-day',
  'morning',
  'countdown',
  'approaching',
  'at-time',
  'urgent',
  'bill-due',
  'changed',
  'cancelled',
] as const;
export type SallyTemplateId = (typeof SALLY_TEMPLATE_IDS)[number];

export interface TemplateSelectionInput {
  kind: 'EVENT' | 'BILL';
  category: string;
  ruleKind: 'RELATIVE' | 'CALENDAR';
  offsetMinutes: number | null;
  dayOffset: number | null;
  localTime: string | null;
  /**
   * EP05: actual timing. For a same-day CALENDAR reminder of a timed appointment the template
   * follows the real time left between the rule's fire time and the appointment start (a 18:30
   * reminder for an 18:40 appointment is "approaching", not a morning summary). Omitted → the
   * rule alone decides (EP03 behaviour).
   */
  allDay?: boolean;
  start?: Date | null;
  fireAt?: Date | null;
}

/** Urgent (coral) styling only very close to the start, or for the urgent category. */
export const URGENT_OFFSET_MAX_MINUTES = 5;
/** "Approaching" — the appointment is within half an hour. */
export const APPROACHING_MAX_MINUTES = 30;
/** A same-day calendar reminder this close to the start reads as a countdown, not a day summary. */
export const SAME_DAY_COUNTDOWN_MAX_MINUTES = 180;

function byLead(minutes: number, category: string): SallyTemplateId {
  if (minutes <= 0) return category === 'urgent' ? 'urgent' : 'at-time';
  if (minutes <= URGENT_OFFSET_MAX_MINUTES || category === 'urgent') return 'urgent';
  if (minutes <= APPROACHING_MAX_MINUTES) return 'approaching';
  return 'countdown';
}

export function selectReminderTemplate(i: TemplateSelectionInput): SallyTemplateId {
  if (i.kind === 'BILL') return 'bill-due';
  if (i.ruleKind === 'CALENDAR') {
    if ((i.dayOffset ?? 0) <= -1) return 'previous-day';
    if (!i.allDay && i.start && i.fireAt) {
      const lead = Math.round((i.start.getTime() - i.fireAt.getTime()) / 60_000);
      if (lead <= SAME_DAY_COUNTDOWN_MAX_MINUTES) return byLead(lead, i.category);
    }
    return 'morning';
  }
  return byLead(i.offsetMinutes ?? 0, i.category);
}

// ───────────────────────── Thai status labels (web + admin)

export const DELIVERY_STATUS_LABEL_TH: Record<DeliveryStatus, string> = {
  PENDING: 'ตั้งเวลาแล้ว',
  CLAIMED: 'กำลังเตรียมส่ง',
  SENDING: 'กำลังส่ง',
  RETRY_PENDING: 'รอส่งซ้ำ',
  ACCEPTED: 'LINE รับข้อความแล้ว',
  FAILED: 'ส่งไม่สำเร็จ',
  SUPPRESSED: 'ไม่ส่ง (ตามเงื่อนไข)',
  CANCELLED: 'ยกเลิกแล้ว',
  EXPIRED: 'หมดเวลา ไม่ได้ส่ง',
  QUOTA_BLOCKED: 'โควตาไม่พอ ไม่ได้ส่ง',
  DELIVERY_UNCERTAIN: 'ไม่ทราบผลการส่ง',
};

export const DELIVERY_REASON_LABEL_TH: Partial<Record<DeliveryReason, string>> = {
  'delivery-paused': 'หยุดการส่งชั่วคราว',
  'emergency-stop': 'หยุดฉุกเฉิน',
  superseded: 'นัดถูกแก้ไข เวลานี้ไม่ใช้แล้ว',
  stale: 'เลยเวลาเกิน 10 นาที',
  'appointment-cancelled': 'นัดถูกยกเลิก',
  'bill-paid': 'ชำระแล้ว — ไม่ต้องเตือน',
  'destination-inactive': 'ปลายทางไม่พร้อม',
  'destination-detached': 'ปลายทางถูกนำออก',
  'destination-not-authorized': 'ไม่มีสิทธิ์ส่งไปปลายทางนี้',
  'recipient-inactive': 'ผู้รับไม่ได้ใช้งาน',
  'recipient-cannot-view': 'ผู้รับไม่มีสิทธิ์เห็นนัด',
  'recipient-unfollowed': 'ผู้รับบล็อก Sally',
  'synthetic-quarantine': 'ข้อมูลทดสอบ EP02 (กักไว้)',
  'outbound-disabled': 'ระบบส่งยังปิดอยู่',
  'dry-run': 'ทดลองคำนวณ ไม่ได้ส่งจริง',
  'not-in-allow-list': 'ไม่อยู่ในรายชื่อทดสอบ',
  'live-test-cap-reached': 'ครบเพดานการทดสอบ',
  'production-window-closed': 'การอนุมัติส่งจริงหมดอายุ',
  'production-budget-reached': 'ครบงบข้อความของเดือนนี้',
  'production-rate-limit': 'ส่งถี่เกินกำหนด — ระบบหยุดฉุกเฉินอัตโนมัติ',
  'not-in-beta-cohort': 'ผู้รับไม่ได้อยู่ในรายชื่อผู้ร่วมทดลอง',
  'beta-cohort-over-limit': 'รายชื่อผู้ร่วมทดลองเกินจำนวนที่อนุมัติ — หยุดฉุกเฉิน',
  'quota-exhausted': 'โควตาเดือนนี้หมด',
  'quota-unavailable': 'อ่านโควตาไม่ได้',
  'quota-stale': 'ข้อมูลโควตาไม่เป็นปัจจุบัน',
  'group-cost-unknown': 'ไม่ทราบจำนวนสมาชิกกลุ่ม',
  'group-cost-changed': 'จำนวนสมาชิกกลุ่มเปลี่ยนระหว่างรอตรวจสอบผลส่ง',
  'authorization-changed': 'สิทธิ์ของผู้สร้างหรือผู้รับเปลี่ยนก่อนส่ง',
  'group-not-enabled': 'ยังไม่ได้เปิดการส่งเข้ากลุ่ม LINE',
  'provider-rejected': 'LINE ปฏิเสธคำขอ',
  'provider-monthly-limit': 'LINE แจ้งโควตาเต็ม',
  'retry-exhausted': 'ลองส่งครบจำนวนครั้งแล้ว',
};
export function normalizeControlReason(value: string): string | null {
  // eslint-disable-next-line no-control-regex -- keep the control reason on a single line
  const reason = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const length = [...reason].length;
  return length >= 3 && length <= 200 ? reason : null;
}
