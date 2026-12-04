/**
 * EP05 FLOW monitor — optional owner alert over LINE (AUD-004). PREPARED, DISABLED BY DEFAULT.
 *
 * It sends a short privacy-safe text (check name and level only) straight from the monitor
 * process to each ACTIVE OWNER's private Sally chat, so an alert does not depend on the
 * notification worker it reports on. It is a real LINE message, so it runs only when BOTH:
 *   - the environment carries FLOW_MONITOR_ALERTS=owner-approved:monitor-alerts, and
 *   - flow-admin monitor is invoked with --alerts (scripts/flow-monitor.ps1 -Alerts).
 * Bounds: at most MAX_ALERTS_PER_DAY alerts per 24 h; one per incident (deterministic retry key);
 * each send is committed to FLOW's quota-month ledger under its row lock and refused when it
 * would touch the LINE quota reserve. Alerts bypass the delivery control on purpose: they are
 * most needed exactly when sending is stopped.
 */
import { createHash } from 'node:crypto';
import { quotaMonthKey } from '@flow/shared';
import type { LineMessagingReader } from '../line/messaging.js';
import type { LinePusher } from '../line/outbound.js';
import type { Store } from '../store/types.js';
import type { MonitorAlert } from './monitor.js';

export const MONITOR_ALERT_APPROVAL = 'owner-approved:monitor-alerts';
export const MAX_ALERTS_PER_DAY = 5;

/** Deterministic UUID-shaped retry key: the same incident × recipient never pushes twice. */
export function alertRetryKey(incidentId: string, destinationId: string): string {
  const h = createHash('sha256')
    .update(`flow-monitor|${incidentId}|${destinationId}`)
    .digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function alertText(a: MonitorAlert): string {
  const level = a.level === 'CRITICAL' ? 'วิกฤต — หยุดส่งอัตโนมัติแล้ว' : 'เตือน';
  return `[FLOW] ระบบเฝ้าระวัง: ${a.check} (${level}) โปรดเปิด Admin Center เพื่อตรวจสอบ`;
}

export interface AlertSendResult {
  attempted: number;
  sent: number;
  skipped: string[];
}

export async function sendOwnerAlerts(deps: {
  store: Store;
  pusher: LinePusher;
  reader: LineMessagingReader;
  now: Date;
  alerts: MonitorAlert[];
  safetyReserve: number;
}): Promise<AlertSendResult> {
  const { store, pusher, reader, now } = deps;
  const result: AlertSendResult = { attempted: 0, sent: 0, skipped: [] };
  if (!deps.alerts.length) return result;
  const dayAgo = new Date(now.getTime() - 24 * 3_600_000);
  const recent = (await store.listIncidents({ limit: 200 })).filter(
    (i) => i.alertedAt && i.alertedAt >= dayAgo,
  ).length;
  let budget = Math.max(0, MAX_ALERTS_PER_DAY - recent);
  const owners = await store.listUsers({ statuses: ['ACTIVE'], globalRoles: ['OWNER'], limit: 5 });
  const targets: { destinationId: string; to: string }[] = [];
  for (const o of owners) {
    const identity = await store.getIdentityByUserId(o.id);
    const d = identity ? await store.getDestinationByTarget(identity.lineUserId) : null;
    if (d && d.kind === 'PRIVATE_USER' && d.status === 'ACTIVE' && d.userId === o.id)
      targets.push({ destinationId: d.id, to: d.lineTargetId });
  }
  if (!targets.length) {
    result.skipped.push('no owner private chat');
    return result;
  }
  let quota: { used: number; limit: number | null };
  try {
    const [q, u] = await Promise.all([reader.getQuota(), reader.getConsumption()]);
    quota = { used: u.totalUsage, limit: q.type === 'limited' ? (q.value ?? 0) : null };
  } catch {
    result.skipped.push('LINE quota unreadable');
    return result;
  }
  const month = quotaMonthKey(now);
  for (const a of deps.alerts) {
    if (budget < targets.length) {
      result.skipped.push(`${a.check}: daily alert limit`);
      continue;
    }
    // Reserve under the ledger lock first; a refused reservation sends nothing.
    const reserved = await store.transaction(async (tx) => {
      const m = await tx.lockQuotaMonth(month, now);
      const used = Math.max(quota.used, m.providerUsed ?? 0, m.committedTotal) + m.reserved;
      if (quota.limit !== null && used + targets.length > quota.limit - deps.safetyReserve)
        return false;
      await tx.updateQuotaMonth(month, {
        committedTotal: m.committedTotal + targets.length,
        committedSinceRead: m.committedSinceRead + targets.length,
        updatedAt: now,
      });
      return true;
    });
    if (!reserved) {
      result.skipped.push(`${a.check}: LINE quota reserve`);
      continue;
    }
    budget -= targets.length;
    for (const t of targets) {
      result.attempted += 1;
      const r = await pusher
        .push({
          to: t.to,
          messages: [{ type: 'text', text: alertText(a) }],
          retryKey: alertRetryKey(a.incidentId, t.destinationId),
        })
        .catch(() => null);
      if (r?.kind === 'accepted') result.sent += 1;
    }
    await store.updateIncident(a.incidentId, { alertedAt: now });
  }
  return result;
}
