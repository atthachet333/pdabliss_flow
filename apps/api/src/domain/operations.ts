/**
 * Platform Administration Center read models (EP02 consolidated): dashboard metrics, the
 * Activity Center, LINE quota, LINE friends, health and notification status.
 *
 * The query layer selects authorized items before applying admin filters or aggregates.
 * The projection keeps creator identity, bill amounts, notes, and private recipients out
 * of the Activity Center and checks appointment visibility again before including titles.
 *  - Masked LINE identifiers only ("U1a2b…9f0e"); never the raw id.
 *  - Unavailable, stale or unconfigured metrics are labelled, never reported as zero.
 *  - Delivery job counts and billable recipient-message counts are never combined.
 */
import type {
  DeliveryBriefDto,
  DeliveryStatus,
  ActivityDto,
  ActivityItemDto,
  AdminOverviewDto,
  FriendsDto,
  HealthDto,
  MetricDto,
  NotificationOverviewDto,
  QuotaDto,
  ReminderRuleStatus,
} from '@flow/shared';
import {
  addDaysToLocalDate,
  decideQuota,
  DELIVERY_STATUS_GROUPS,
  quotaMonthKey,
  quotaWarningLevel,
  zonedLocalToUtc,
} from '@flow/shared';
import { dedupeKey, unambiguousQuotaMonth } from '../notifications/engine.js';
import { NotificationAdminService, safeReason } from './notifications.js';
import { CohortAdminService } from './cohort.js';
import { MonitorAdminService } from './monitor-admin.js';
import type { Clock } from '../core/context.js';
import { badRequest } from '../core/context.js';
import { LineApiError, type LineMessagingReader } from '../line/messaging.js';
import type { Store, UserRow } from '../store/types.js';
import type { DestinationService } from './destinations.js';
import {
  type Actor,
  appointmentViewScope,
  canGlobal,
  canViewAppointment,
  isOwner,
} from './policy.js';

const TZ = 'Asia/Bangkok';
const MAX_ACTIVITY_RANGE_DAYS = 62;
export const SECURITY_AUDIT_EXCLUDED_TYPES = ['appointment', 'appointment_series'];

export function maskLineId(lineUserId: string): string {
  return lineUserId.length > 9 ? `${lineUserId.slice(0, 5)}…${lineUserId.slice(-4)}` : '…';
}

export interface IntegrationFlags {
  login: boolean;
  messagingRead: boolean;
  webhook: boolean;
}

export class OperationsService {
  private lastQuota: {
    at: Date;
    month: string | null;
    value: Pick<QuotaDto, 'type' | 'limit' | 'used' | 'remaining' | 'percent' | 'warningLevel'>;
  } | null = null;
  private readonly startedAt: Date;
  private lastInsight: { at: Date; value: FriendsDto['aggregate'] } | null = null;
  readonly notificationAdmin: NotificationAdminService;
  readonly cohort: CohortAdminService;
  readonly monitor: MonitorAdminService;

  constructor(
    private readonly store: Store,
    private readonly clock: Clock,
    private readonly destinations: DestinationService,
    private readonly messaging: LineMessagingReader | null,
    private readonly flags: IntegrationFlags,
    private readonly version: string,
  ) {
    this.startedAt = clock();
    this.notificationAdmin = new NotificationAdminService(store, clock);
    this.cohort = new CohortAdminService(store, clock);
    this.monitor = new MonitorAdminService(store, clock);
  }

  // ───────────────────────── dashboard

  async overview(actor: Actor): Promise<AdminOverviewDto> {
    const owner = isOwner(actor);
    const now = this.clock();
    const m: AdminOverviewDto['metrics'] = {};
    const measured = (value: number, to: string, extra: Partial<MetricDto> = {}): MetricDto => ({
      status: 'measured',
      value,
      to,
      ...extra,
    });
    m.usersTotal = measured(await this.store.countUsers({}), '/admin/users');
    m.requestsPending = measured(
      await this.store.countAccessRequests({ statuses: ['PENDING'] }),
      '/admin/requests?status=PENDING',
    );
    m.usersActive = measured(
      await this.store.countUsers({ statuses: ['ACTIVE'] }),
      '/admin/users?status=ACTIVE',
    );
    m.usersRestricted = measured(
      await this.store.countUsers({ statuses: ['SUSPENDED', 'REVOKED'] }),
      '/admin/users?status=RESTRICTED',
    );
    m.workspaces = measured(
      await this.store.countWorkspaces({
        statuses: ['ACTIVE'],
        kinds: ['FAMILY', 'COMPANY', 'CUSTOM'],
      }),
      '/admin/workspaces',
    );
    m.audit24h = measured(
      await this.store.countAudit({
        since: new Date(now.getTime() - 86_400_000),
        excludeResourceTypes: SECURITY_AUDIT_EXCLUDED_TYPES,
      }),
      '/admin/audit',
    );
    if (owner) {
      const scope = appointmentViewScope(actor);
      const appointmentIds = await this.store.visibleAppointmentIds(scope);
      const g = await this.destinations.counts();
      m.groupsPending = measured(g.pendingGroups, '/admin/groups?status=PENDING');
      m.groupsRegistered = measured(g.activeGroups, '/admin/groups?status=ACTIVE');
      const counts = await this.store.countReminderRules({
        scope,
        statuses: ['SCHEDULED'],
        fireFrom: now,
        fireTo: new Date(now.getTime() + 7 * 86_400_000),
      });
      m.remindersCalculated = measured(counts.SCHEDULED ?? 0, '/admin/activity?status=SCHEDULED', {
        noteTh: 'เวลาแจ้งเตือนที่คำนวณไว้ใน 7 วัน — ยังไม่มีการส่งจริง',
      });
      const since30 = new Date(now.getTime() - 30 * 86_400_000);
      const dq = await this.store.countDeliveries({ appointmentIds, fireFrom: since30 });
      const dcount = (...st: DeliveryStatus[]) => st.reduce((n, x) => n + (dq[x] ?? 0), 0);
      const flow = {
        source: 'flow' as const,
        noteTh: 'งานส่ง (job) 30 วันล่าสุด — ไม่ใช่จำนวนข้อความที่ถูกนับโควตา',
      };
      m.deliveriesPending = measured(
        dcount(...DELIVERY_STATUS_GROUPS.IN_PROGRESS),
        '/admin/notifications/deliveries?status=IN_PROGRESS',
        flow,
      );
      m.deliveriesRetry = measured(
        dcount('RETRY_PENDING'),
        '/admin/notifications/deliveries?status=RETRY_PENDING',
        flow,
      );
      m.deliveriesAccepted = measured(
        dcount('ACCEPTED'),
        '/admin/notifications/deliveries?status=ACCEPTED',
        {
          ...flow,
          noteTh: 'LINE รับคำขอส่งแล้ว (ไม่ได้แปลว่าผู้รับอ่านแล้ว) — 30 วันล่าสุด',
        },
      );
      m.notificationFailures = measured(
        dcount(...DELIVERY_STATUS_GROUPS.NEEDS_REVIEW),
        '/admin/notifications/deliveries?status=NEEDS_REVIEW',
        { ...flow, noteTh: 'ส่งไม่สำเร็จหรือไม่ทราบผล — 30 วันล่าสุด' },
      );
      m.deliveriesSuppressed = measured(
        dcount(...DELIVERY_STATUS_GROUPS.NOT_SENT),
        '/admin/notifications/deliveries?status=NOT_SENT',
        flow,
      );
      m.deliveriesExpired = measured(
        dcount('EXPIRED'),
        '/admin/notifications/deliveries?status=EXPIRED',
        flow,
      );
      const worker = await this.notificationAdmin.worker();
      m.worker = {
        status:
          worker.status === 'running'
            ? 'measured'
            : worker.status === 'stale'
              ? 'stale'
              : 'unavailable',
        value: worker.status === 'running' ? worker.instances : null,
        to: '/admin/health',
        source: 'worker',
        asOf: worker.lastBeatAt,
        noteTh:
          worker.status === 'running'
            ? `worker ทำงาน · โหมด ${worker.mode}`
            : worker.status === 'stale'
              ? 'สัญญาณล่าสุดจาก worker เก่าเกิน 90 วินาที'
              : 'worker ไม่ได้ทำงาน — ไม่มีการส่งแจ้งเตือน',
      };
      const q = await this.quota(actor);
      m.quota =
        q.status === 'available' || q.status === 'stale'
          ? {
              status: q.status === 'stale' ? 'unavailable' : 'measured',
              value: q.used,
              total: q.limit,
              to: '/admin/quota',
              ...(q.status === 'stale' ? { noteTh: 'แสดงค่าล่าสุดที่อ่านได้ — ข้อมูลอาจไม่เป็นปัจจุบัน' } : {}),
            }
          : {
              status: 'unavailable',
              value: null,
              to: '/admin/quota',
              noteTh:
                q.status === 'not-configured'
                  ? 'ยังไม่ได้ตั้งค่าการอ่านโควตาจาก LINE'
                  : 'อ่านโควตาจาก LINE ไม่ได้ในขณะนี้',
            };
      const fc = await this.store.countLineFriends();
      m.friends = measured(fc.FOLLOWING ?? 0, '/admin/friends', {
        source: 'flow',
        noteTh: 'เพื่อนที่ FLOW ระบุตัวได้จากเหตุการณ์ follow ที่ลงลายเซ็น — ไม่ใช่ผู้ติดตามทั้งหมด',
      });
      const agg = await this.followerInsight(now);
      m.followers = {
        status: agg.status,
        value: agg.followers,
        to: '/admin/friends',
        source: 'line',
        asOf: agg.date,
        noteTh: agg.noteTh,
      };
      const h = await this.health(actor);
      m.health = {
        status: 'measured',
        value: h.database.status === 'ok' ? 1 : 0,
        to: '/admin/health',
        noteTh: h.database.status === 'ok' ? 'API และฐานข้อมูลทำงานปกติ' : 'ฐานข้อมูลไม่พร้อม',
      };
    }
    return { generatedAt: now.toISOString(), ownerOnly: !owner, metrics: m };
  }

  // ───────────────────────── Activity Center

  async activity(
    actor: Actor,
    q: {
      from: string;
      to: string;
      status?: ReminderRuleStatus;
      workspaceId?: string;
      limit: number;
      offset: number;
    },
  ): Promise<ActivityDto> {
    const span = Math.round(
      (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000,
    );
    if (span < 0 || span > MAX_ACTIVITY_RANGE_DAYS) throw badRequest('RANGE_TOO_LARGE');
    const fireFrom = zonedLocalToUtc(q.from, '00:00', TZ);
    const fireTo = new Date(
      zonedLocalToUtc(addDaysToLocalDate(q.to, 1), '00:00', TZ).getTime() - 1,
    );
    const scope = appointmentViewScope(actor);
    const workspaceIds = q.workspaceId ? [q.workspaceId] : undefined;
    const rows = await this.store.listReminderActivity({
      scope,
      fireFrom,
      fireTo,
      ...(q.status ? { statuses: [q.status] } : {}),
      ...(workspaceIds ? { workspaceIds } : {}),
      limit: q.limit + 1,
      offset: q.offset,
    });
    const wsIds = [...new Set(rows.map((r) => r.bundle.appointment.workspaceId))];
    const workspaces = new Map(
      (await this.store.listWorkspaces({ ids: wsIds, limit: wsIds.length || 1 })).map((w) => [
        w.id,
        w,
      ]),
    );
    const destIds = [
      ...new Set(rows.flatMap((r) => r.bundle.destinations.map((d) => d.destinationId))),
    ];
    const dests = new Map(
      (destIds.length
        ? await this.store.listDestinations({ ids: destIds, limit: destIds.length })
        : []
      ).map((d) => [d.id, d]),
    );
    const pageRows = rows.slice(0, q.limit);
    const deliveries = await this.store.listDeliveries({
      appointmentIds: [...new Set(pageRows.map((r) => r.bundle.appointment.id))],
      fireFrom,
      fireTo,
      limit: 2000,
    });
    const byKey = new Map(deliveries.map((d) => [Buffer.from(d.dedupeKey).toString('hex'), d]));
    const items: ActivityItemDto[] = pageRows.map(({ rule, bundle }) => {
      const a = bundle.appointment;
      const ws = workspaces.get(a.workspaceId);
      const personal = ws?.kind === 'PERSONAL';
      const content = canViewAppointment(actor, bundle);
      const fire = rule.fireAt as Date;
      const hour = new Date(Math.floor(fire.getTime() / 3_600_000) * 3_600_000);
      return {
        fireAt: (content ? fire : hour).toISOString(),
        precision: content ? 'minute' : 'hour',
        reminderKind: rule.kind,
        status: rule.status,
        // A personal workspace never names its owner here.
        workspace: {
          id: personal ? null : a.workspaceId,
          name: personal ? 'พื้นที่ส่วนตัวของสมาชิก' : (ws?.name ?? ''),
          kind: ws?.kind ?? 'CUSTOM',
        },
        destinations: bundle.destinations.map((d) => {
          const row = dests.get(d.destinationId);
          const kind = row?.kind ?? 'PRIVATE_USER';
          return { kind, label: kind === 'GROUP' && content ? (row?.label ?? null) : null };
        }),
        recurring: content ? a.seriesId !== null : null,
        itemKind: content ? a.kind : null,
        title: content ? a.title : null,
        redacted: !content,
        delivery: bundle.destinations.map((d): DeliveryBriefDto => {
          const row = byKey.get(
            Buffer.from(dedupeKey(a.id, d.destinationId, fire)).toString('hex'),
          );
          return row
            ? {
                status: row.status,
                attempts: row.attempts,
                reason: safeReason(row.reasonCode, content),
              }
            : { status: 'NOT_QUEUED', attempts: 0, reason: null };
        }),
      };
    });
    const totals = await this.store.countReminderRules({
      fireFrom,
      fireTo,
      scope: workspaceIds
        ? { ...scope, workspaceIds: scope.workspaceIds.filter((id) => workspaceIds.includes(id)) }
        : scope,
    });
    return {
      from: q.from,
      to: q.to,
      items,
      totals,
      hasMore: rows.length > q.limit,
      limit: q.limit,
      offset: q.offset,
    };
  }

  // ───────────────────────── LINE quota (read-only; never sends)

  /** FLOW's own ledger for the current Bangkok month (reservations + delivery log). */
  private async ledger(now: Date, appointmentIds: string[]) {
    const month = quotaMonthKey(now);
    const m = await this.store.getQuotaMonth(month);
    const monthStart = zonedLocalToUtc(`${month}-01`, '00:00', TZ);
    const acc = await this.store.sumDeliveryCost({
      appointmentIds,
      statuses: ['ACCEPTED'],
      since: monthStart,
    });
    const unc = await this.store.sumDeliveryCost({
      appointmentIds,
      statuses: ['DELIVERY_UNCERTAIN'],
      since: monthStart,
    });
    const blocked = await this.store.sumDeliveryCost({
      appointmentIds,
      statuses: ['QUOTA_BLOCKED'],
      since: monthStart,
    });
    const safetyReserve = 0;
    const committed = Math.max(m?.committedSinceRead ?? 0, m?.committedTotal ?? 0);
    const effective =
      m && unambiguousQuotaMonth(now, now) ? { ...m, committedSinceRead: committed } : null;
    const decision = decideQuota(effective, 1, now, { safetyReserve });
    return {
      reservations: {
        status: 'measured' as const,
        reserved: m?.reserved ?? 0,
        committedSinceRead: committed,
        available: decision.available,
        dispatch: decision.ok ? ('allowed' as const) : decision.reason,
        safetyReserve,
      },
      flowLog: {
        status: 'measured' as const,
        month,
        acceptedJobs: acc.jobs,
        acceptedCost: acc.cost,
        uncertainJobs: unc.jobs,
        uncertainCost: unc.cost,
        quotaBlockedJobs: blocked.jobs,
      },
    };
  }

  async quota(actor: Actor): Promise<QuotaDto> {
    const now = this.clock();
    const empty = { type: null, limit: null, used: null, remaining: null, percent: null };
    const unavailableLedger = {
      reservations: {
        status: 'unavailable' as const,
        reserved: null,
        committedSinceRead: null,
        available: null,
        dispatch: 'quota-unavailable' as const,
        safetyReserve: 0,
      },
      flowLog: {
        status: 'unavailable' as const,
        month: null,
        acceptedJobs: 0,
        acceptedCost: 0,
        uncertainJobs: 0,
        uncertainCost: 0,
        quotaBlockedJobs: 0,
      },
    };
    const safeLedger = async () => {
      try {
        const appointmentIds = await this.store.visibleAppointmentIds(appointmentViewScope(actor));
        return await this.ledger(now, appointmentIds);
      } catch {
        return unavailableLedger;
      }
    };
    const base = { checkedAt: now.toISOString() };
    if (!this.messaging)
      return {
        ...base,
        ...empty,
        ...(await safeLedger()),
        warningLevel: null,
        status: 'not-configured',
        month: null,
        lastSuccessAt: null,
        errorKind: null,
      };
    const month = unambiguousQuotaMonth(now, now);
    try {
      const [quota, usage] = await Promise.all([
        this.messaging.getQuota(),
        this.messaging.getConsumption(),
      ]);
      const limit = quota.type === 'limited' ? (quota.value ?? null) : null;
      const used = usage.totalUsage;
      const value = {
        type: quota.type === 'limited' ? ('limited' as const) : ('unlimited' as const),
        limit,
        used,
        remaining: limit === null ? null : Math.max(0, limit - used),
        percent: limit ? Math.min(100, Math.round((used / limit) * 1000) / 10) : null,
        warningLevel: quotaWarningLevel(used, limit),
      };
      this.lastQuota = { at: now, month, value };
      return {
        ...base,
        ...value,
        ...(await safeLedger()),
        status: 'available',
        month,
        lastSuccessAt: now.toISOString(),
        errorKind: null,
      };
    } catch (e) {
      const errorKind = e instanceof LineApiError ? e.kind : 'unexpected';
      if (this.lastQuota)
        return {
          ...base,
          ...this.lastQuota.value,
          ...(await safeLedger()),
          status: 'stale',
          month: this.lastQuota.month,
          lastSuccessAt: this.lastQuota.at.toISOString(),
          errorKind,
        };
      return {
        ...base,
        ...empty,
        ...(await safeLedger()),
        warningLevel: null,
        status: 'unavailable',
        month: null,
        lastSuccessAt: null,
        errorKind,
      };
    }
  }

  // ───────────────────────── LINE friends

  /** Aggregate follower insight for yesterday (UTC+9). Cached 1 h (LINE allows 60 reads/hour). */
  private async followerInsight(now: Date): Promise<FriendsDto['aggregate']> {
    if (this.lastInsight && now.getTime() - this.lastInsight.at.getTime() < 3_600_000)
      return this.lastInsight.value;
    const jst = new Date(now.getTime() + 9 * 3_600_000 - 86_400_000);
    const ymd = jst.toISOString().slice(0, 10);
    const note =
      'สถิติรวมจาก LINE (insight) ของวันที่รายงาน — “followers” นับการเพิ่มเพื่อนสะสม ไม่ลดเมื่อถูกบล็อก ข้อมูลช้าประมาณ 1 วัน';
    if (!this.messaging?.getFollowerInsight)
      return {
        status: 'not-configured',
        followers: null,
        targetedReaches: null,
        blocks: null,
        date: null,
        noteTh: 'ยังไม่ได้ตั้งค่า Messaging API สำหรับอ่านสถิติ',
      };
    let value: FriendsDto['aggregate'];
    try {
      const r = await this.messaging.getFollowerInsight(ymd.replace(/-/g, ''));
      value =
        r.status === 'ready'
          ? {
              status: 'measured',
              followers: r.followers ?? null,
              targetedReaches: r.targetedReaches ?? null,
              blocks: r.blocks ?? null,
              date: ymd,
              noteTh: note,
            }
          : {
              status: 'unavailable',
              followers: null,
              targetedReaches: null,
              blocks: null,
              date: ymd,
              noteTh: 'LINE ยังคำนวณสถิติของวันที่รายงานไม่เสร็จ (unready)',
            };
    } catch (e) {
      return this.lastInsight
        ? { ...this.lastInsight.value, status: 'stale' }
        : {
            status: 'unavailable',
            followers: null,
            targetedReaches: null,
            blocks: null,
            date: null,
            noteTh: `อ่านสถิติผู้ติดตามจาก LINE ไม่ได้ (${e instanceof LineApiError ? e.kind : 'unexpected'})`,
          };
    }
    this.lastInsight = { at: now, value };
    return value;
  }

  async friends(
    _actor: Actor,
    q: { text?: string; status?: UserRow['status']; limit: number; offset: number },
  ): Promise<FriendsDto> {
    const now = this.clock();
    const users = await this.store.listUsers({
      ...(q.status ? { statuses: [q.status] } : {}),
      ...(q.text ? { text: q.text } : {}),
      limit: q.limit + 1,
      offset: q.offset,
    });
    const page = users.slice(0, q.limit);
    const identities = await this.store.listIdentities(page.map((u) => u.id));
    const ids = new Map(identities.map((i) => [i.userId, i]));
    const friendRows = identities.length
      ? await this.store.listLineFriends({
          lineUserIds: identities.map((i) => i.lineUserId),
          limit: identities.length,
        })
      : [];
    const byLine = new Map(friendRows.map((f) => [f.lineUserId, f]));
    const counts = await this.store.countLineFriends();
    const all = await this.store.listLineFriends({ limit: 500 });
    const linked = new Set(
      (
        await this.store.listIdentities(
          (await this.store.listUsers({ limit: 1000 })).map((u) => u.id),
        )
      ).map((i) => i.lineUserId),
    );
    const unlinkedRows = all.filter((f) => !linked.has(f.lineUserId));
    const state = (s: string | undefined) =>
      s === 'FOLLOWING'
        ? ('friend' as const)
        : s === 'BLOCKED'
          ? ('blocked' as const)
          : ('unknown' as const);
    return {
      aggregate: await this.followerInsight(now),
      registry: {
        status: this.flags.webhook ? 'measured' : 'not-configured',
        coverageTh:
          'รายการเพื่อนที่ระบุตัวได้มาจากเหตุการณ์ follow/unfollow ที่ลงลายเซ็นซึ่ง FLOW ได้รับ “ตั้งแต่เปิด webhook” เท่านั้น — เพื่อนที่เพิ่ม Sally ก่อนหน้านั้นจะเป็น “ไม่ทราบ” จนกว่าจะมีเหตุการณ์ใหม่ บัญชี LINE OA นี้ไม่ใช่บัญชีรับรอง (verified/premium) จึงดึงรายชื่อผู้ติดตามย้อนหลังทั้งหมดไม่ได้ และการเป็นเพื่อนไม่ได้ให้สิทธิ์ใช้ FLOW',
        following: counts.FOLLOWING ?? 0,
        blocked: counts.BLOCKED ?? 0,
        followerIdListing: 'not-available',
      },
      accounts: {
        registered: await this.store.countUsers({}),
        approved: await this.store.countUsers({ statuses: ['ACTIVE'] }),
        pending: await this.store.countUsers({ statuses: ['PENDING'] }),
      },
      items: page.flatMap((u) => {
        const i = ids.get(u.id);
        if (!i) return [];
        const f = byLine.get(i.lineUserId);
        return [
          {
            userId: u.id,
            displayName: u.displayName,
            maskedLineId: maskLineId(i.lineUserId),
            firstObservedAt: i.createdAt.toISOString(),
            lastVerifiedAt: i.lastVerifiedAt.toISOString(),
            friendship: state(f?.status),
            lastFollowAt: f?.lastFollowAt?.toISOString() ?? null,
            lastUnfollowAt: f?.lastUnfollowAt?.toISOString() ?? null,
            flowStatus: u.status,
          },
        ];
      }),
      unlinked: unlinkedRows.slice(0, 50).map((f) => ({
        maskedLineId: maskLineId(f.lineUserId),
        lineDisplayName: f.displayName,
        friendship: state(f.status),
        firstFollowAt: f.firstFollowAt?.toISOString() ?? null,
        lastFollowAt: f.lastFollowAt?.toISOString() ?? null,
        lastUnfollowAt: f.lastUnfollowAt?.toISOString() ?? null,
        profileObservedAt: f.profileObservedAt?.toISOString() ?? null,
      })),
      unlinkedCount: unlinkedRows.length,
      hasMore: users.length > q.limit,
      limit: q.limit,
      offset: q.offset,
    };
  }

  // ───────────────────────── health

  async health(actor: Actor): Promise<HealthDto> {
    const now = this.clock();
    const appointmentIds = await this.store.visibleAppointmentIds(appointmentViewScope(actor));
    let database: HealthDto['database'] = { status: 'unavailable', latencyMs: null };
    const t0 = Date.now();
    try {
      await this.store.countWorkspaces({ statuses: ['ACTIVE'] });
      database = { status: 'ok', latencyMs: Date.now() - t0 };
    } catch {
      database = { status: 'unavailable', latencyMs: null };
    }
    const worker = await this.notificationAdmin.worker().catch(() => null);
    const control = await this.store.getControl().catch(() => undefined);
    const queue = await this.store
      .countDeliveries({
        appointmentIds,
        statuses: ['PENDING', 'RETRY_PENDING', 'CLAIMED', 'SENDING'],
      })
      .catch(() => null);
    const due = await this.store
      .countDeliveries({ appointmentIds, statuses: ['PENDING', 'RETRY_PENDING'], dueBefore: now })
      .catch(() => null);
    const oldest = await this.store.oldestDue(now, appointmentIds).catch(() => null);
    const webhook = await this.store
      .webhookStats(new Date(now.getTime() - 86_400_000))
      .catch(() => ({ lastEventAt: null, count: 0 }));
    const month = await this.store.getQuotaMonth(quotaMonthKey(now)).catch(() => null);
    const sum = (o: Partial<Record<DeliveryStatus, number>>) =>
      Object.values(o).reduce((a, b) => a + (b ?? 0), 0);
    return {
      checkedAt: now.toISOString(),
      api: {
        status: 'ok',
        version: this.version,
        uptimeSeconds: Math.max(0, Math.round((now.getTime() - this.startedAt.getTime()) / 1000)),
      },
      database,
      line: {
        login: this.flags.login ? 'configured' : 'not-configured',
        messagingRead: this.flags.messagingRead ? 'configured' : 'not-configured',
        webhook: this.flags.webhook ? 'configured' : 'not-configured',
        outbound: worker && worker.status === 'running' && worker.mode ? worker.mode : 'unknown',
      },
      worker: worker ?? (await import('./notifications.js')).workerState([], now),
      notificationEngine: {
        control: control === undefined ? 'unknown' : (control?.state ?? 'RUNNING'),
        queueDepth: queue ? sum(queue) : null,
        dueNow: due ? sum(due) : null,
        oldestDueAgeSeconds: oldest
          ? Math.max(0, Math.round((now.getTime() - oldest.getTime()) / 1000))
          : null,
        retryPending: queue ? (queue.RETRY_PENDING ?? 0) : null,
        lastAcceptedAt:
          (await this.store.lastAcceptedAt(appointmentIds).catch(() => null))?.toISOString() ??
          null,
      },
      webhook: {
        lastEventAt: webhook.lastEventAt?.toISOString() ?? null,
        events24h: webhook.count,
      },
      quotaFreshness: {
        lastReadAt: month?.providerReadAt?.toISOString() ?? null,
        ageSeconds: month?.providerReadAt
          ? Math.round((now.getTime() - month.providerReadAt.getTime()) / 1000)
          : null,
      },
    };
  }

  async notifications(actor: Actor): Promise<NotificationOverviewDto> {
    const now = this.clock();
    const scope = appointmentViewScope(actor);
    const appointmentIds = await this.store.visibleAppointmentIds(scope);
    const worker = await this.notificationAdmin.worker();
    const due = await this.store.countDeliveries({
      appointmentIds,
      statuses: ['PENDING', 'RETRY_PENDING'],
      dueBefore: now,
    });
    const oldest = await this.store.oldestDue(now, appointmentIds);
    const running = worker.status !== 'not-running';
    return {
      engine: worker.status,
      outboundMode: running && worker.mode ? worker.mode : 'unknown',
      control: await this.notificationAdmin.control(),
      controls: { pause: true, resume: true, emergencyStop: true },
      worker,
      queue: await this.store.countDeliveries({ appointmentIds }),
      dueNow: (due.PENDING ?? 0) + (due.RETRY_PENDING ?? 0),
      oldestDueAgeSeconds: oldest
        ? Math.max(0, Math.round((now.getTime() - oldest.getTime()) / 1000))
        : null,
      calculated: await this.store.countReminderRules({ scope, fireFrom: now }),
      next7Days:
        (
          await this.store.countReminderRules({
            scope,
            statuses: ['SCHEDULED'],
            fireFrom: now,
            fireTo: new Date(now.getTime() + 7 * 86_400_000),
          })
        ).SCHEDULED ?? 0,
    };
  }
}

/** Who may open which Administration Center area (server-side; the UI mirrors it). */
export function adminAreas(actor: Actor) {
  const owner = isOwner(actor);
  return {
    console: canGlobal(actor, 'console.view'),
    roles: canGlobal(actor, 'users.role'),
    groups: canGlobal(actor, 'destinations.manage'),
    operations: owner,
  };
}
