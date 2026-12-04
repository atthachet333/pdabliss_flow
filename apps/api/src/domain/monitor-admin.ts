/**
 * EP05 FLOW monitor status for the Owner Console (read-only). The scheduled monitor
 * (scripts/flow-monitor.ps1 → flow-admin monitor) writes the rows; this only reads them and
 * reports a stale monitor as UNKNOWN so a stopped monitor is itself visible.
 */
import type { MonitorStatusDto } from '@flow/shared';
import { type Clock, ApiError } from '../core/context.js';
import { MONITOR_RUN_CHECK, MONITOR_STALE_MS, worstLevel } from '../ops/monitor.js';
import type { Store } from '../store/types.js';
import { type Actor, isOwner } from './policy.js';

export class MonitorAdminService {
  constructor(
    private readonly store: Store,
    private readonly clock: Clock,
  ) {}

  async status(actor: Actor): Promise<MonitorStatusDto> {
    if (!isOwner(actor)) throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
    const now = this.clock();
    const rows = await this.store.listMonitorChecks();
    const run = rows.find((r) => r.name === MONITOR_RUN_CHECK) ?? null;
    const stale = !run || now.getTime() - run.observedAt.getTime() > MONITOR_STALE_MS;
    const open = await this.store.listIncidents({ status: 'OPEN', limit: 20 });
    const recent = await this.store.listIncidents({ limit: 20 });
    const incidents = [...open, ...recent.filter((i) => i.status !== 'OPEN')].slice(0, 20);
    const checks = rows.filter((r) => r.name !== MONITOR_RUN_CHECK);
    return {
      level: stale ? 'UNKNOWN' : worstLevel(checks.map((c) => c.level)),
      lastRunAt: run?.observedAt.toISOString() ?? null,
      stale,
      checks: checks.map((c) => ({
        name: c.name,
        level: c.level,
        detail: c.detail,
        observedAt: c.observedAt.toISOString(),
      })),
      incidents: incidents.map((i) => ({
        id: i.id,
        check: i.checkName,
        level: i.level,
        status: i.status,
        detail: i.detail,
        openedAt: i.openedAt.toISOString(),
        lastSeenAt: i.lastSeenAt.toISOString(),
        occurrences: i.occurrences,
        contained: i.contained,
        resolvedAt: i.resolvedAt?.toISOString() ?? null,
      })),
    };
  }
}
