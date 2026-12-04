/**
 * EP05 internal beta — production sending preflight (read-only).
 *
 * Used by `flow-admin production-preflight`, which `flow-deploy.ps1 -Step worker-production`
 * runs before it starts a PRODUCTION worker. Nothing here writes or sends. The LINE calls are
 * read-only GETs (quota, consumption). Output contains only states and counts — never LINE ids,
 * names, appointment text or destination labels.
 *
 * Gates (all must pass): delivery control is EMERGENCY_STOP (the owner resumes it afterwards from
 * the Owner Console); no delivery is in flight; LINE quota is readable; the remaining LINE quota
 * exceeds the safety reserve; budget + reserve fit the 300-message free plan.
 * The forecast (next 7 days of scheduled reminders × ACTIVE private destinations) is advisory:
 * group destinations are listed separately because PRODUCTION never sends to groups.
 */
import type { DeliveryStatus } from '@flow/shared';
import { PRODUCTION_LIMITS, quotaMonthKey } from '@flow/shared';
import type { LineMessagingReader } from '../line/messaging.js';
import type { Store } from '../store/types.js';

const IN_FLIGHT: DeliveryStatus[] = ['CLAIMED', 'SENDING', 'RETRY_PENDING'];
const DAY = 86_400_000;

export interface ProductionPreflightInput {
  now: Date;
  monthlyBudget: number;
  safetyReserve: number;
  horizonDays?: number;
  /** Approval label: reports its beta cohort (empty → warning, oversize → problem). */
  label?: string;
}

export interface ProductionPreflight {
  ok: boolean;
  problems: string[];
  warnings: string[];
  control: string | null;
  users: Record<string, number>;
  destinations: {
    privateActive: number;
    groupActive: number;
    inactive: number;
  };
  deliveries: { inFlight: number; uncertain: number; total: number };
  forecast: {
    horizonDays: number;
    privateMessages: number;
    groupMessagesSuppressed: number;
    busiestDay: number;
    truncated: boolean;
  };
  line: { quotaType: 'limited' | 'none' | null; limit: number | null; used: number | null };
  /** Active owner-approved participants of `label` (null when no label was given). */
  cohort: number | null;
  /** FLOW's month ledger usage the budget is checked against (AUD-001). */
  monthUsed: number;
}

export async function productionPreflight(
  store: Store,
  reader: LineMessagingReader | null,
  input: ProductionPreflightInput,
): Promise<ProductionPreflight> {
  const problems: string[] = [];
  const warnings: string[] = [];
  const horizonDays = input.horizonDays ?? 7;
  const control = await store.getControl();
  if (control?.state !== 'EMERGENCY_STOP')
    problems.push('delivery control must be EMERGENCY_STOP when PRODUCTION starts');
  const cohort = input.label ? await store.countActiveCohortMembers(input.label) : null;
  if (cohort === 0)
    warnings.push(
      `beta cohort "${input.label}" is empty: nothing is sent until the owner adds participants`,
    );
  if (cohort !== null && cohort > PRODUCTION_LIMITS.maxCohort)
    problems.push(`beta cohort exceeds ${PRODUCTION_LIMITS.maxCohort} participants`);
  const ledgerNow = await store.getQuotaMonth(quotaMonthKey(input.now));
  const monthUsed = ledgerNow ? ledgerNow.committedTotal + ledgerNow.reserved : 0;
  if (monthUsed >= input.monthlyBudget)
    warnings.push(
      `FLOW already used ${monthUsed} this month: the budget ${input.monthlyBudget} is reached`,
    );

  const users: Record<string, number> = {};
  for (const u of await store.listUsers({ limit: 1000 }))
    users[u.status] = (users[u.status] ?? 0) + 1;

  const dests = await store.listDestinations({ limit: 1000 });
  const kindOf = new Map(dests.map((d) => [d.id, d]));
  const destinations = {
    privateActive: dests.filter((d) => d.kind === 'PRIVATE_USER' && d.status === 'ACTIVE').length,
    groupActive: dests.filter((d) => d.kind === 'GROUP' && d.status === 'ACTIVE').length,
    inactive: dests.filter((d) => d.status !== 'ACTIVE').length,
  };

  const counts = await store.countDeliveries({});
  const inFlight = IN_FLIGHT.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const uncertain = counts.DELIVERY_UNCERTAIN ?? 0;
  const total = Object.values(counts).reduce((n, v) => n + (v ?? 0), 0);
  if (inFlight) problems.push(`${inFlight} delivery(ies) still in flight`);
  if (uncertain) warnings.push(`${uncertain} delivery(ies) in DELIVERY_UNCERTAIN (review first)`);

  // Forecast: scheduled reminder instants in the horizon × their ACTIVE destinations.
  const limit = 5000;
  const due = await store.listDueReminders({
    fireFrom: input.now,
    fireTo: new Date(input.now.getTime() + horizonDays * DAY),
    limit,
  });
  let privateMessages = 0;
  let groupMessagesSuppressed = 0;
  const perDay = new Map<string, number>();
  for (const r of due) {
    if (r.appointment.status !== 'SCHEDULED' || !r.rule.fireAt) continue;
    for (const ad of r.destinations) {
      const d = kindOf.get(ad.destinationId);
      if (!d || d.status !== 'ACTIVE') continue;
      if (d.kind === 'GROUP') {
        groupMessagesSuppressed += 1;
        continue;
      }
      privateMessages += 1;
      const day = r.rule.fireAt.toISOString().slice(0, 10);
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
  }
  const busiestDay = Math.max(0, ...perDay.values());
  const truncated = due.length >= limit;
  if (truncated) warnings.push('forecast truncated (more than 5000 reminder instants)');
  if (privateMessages > input.monthlyBudget)
    warnings.push(
      `forecast ${privateMessages} messages in ${horizonDays} days exceeds the monthly budget ${input.monthlyBudget}`,
    );

  if (input.monthlyBudget + input.safetyReserve > 300)
    problems.push('monthly budget + safety reserve exceed the 300-message free plan');

  const line: ProductionPreflight['line'] = { quotaType: null, limit: null, used: null };
  if (!reader) problems.push('no LINE channel token: quota cannot be verified');
  else
    try {
      const [q, c] = await Promise.all([reader.getQuota(), reader.getConsumption()]);
      line.quotaType = q.type;
      line.limit = q.value ?? null;
      line.used = c.totalUsage;
      if (q.type === 'limited' && q.value !== null && q.value !== undefined) {
        const remaining = q.value - c.totalUsage;
        if (remaining <= input.safetyReserve)
          problems.push(
            `LINE quota remaining ${remaining} does not exceed the safety reserve ${input.safetyReserve}`,
          );
        else if (privateMessages > remaining - input.safetyReserve)
          warnings.push(
            `forecast ${privateMessages} messages exceeds the spendable LINE quota ${remaining - input.safetyReserve}`,
          );
      }
    } catch {
      problems.push('LINE quota could not be read');
    }

  return {
    ok: problems.length === 0,
    problems,
    warnings,
    control: control?.state ?? null,
    users,
    destinations,
    deliveries: { inFlight, uncertain, total },
    forecast: {
      horizonDays,
      privateMessages,
      groupMessagesSuppressed,
      busiestDay,
      truncated,
    },
    line,
    cohort,
    monthUsed,
  };
}

export interface ProductionStatusInput {
  now: Date;
  /** Approval label; the month session is `<label>-<YYYY-MM>`. */
  label: string;
  month: string;
  /** Window for the per-status summary (fireAt ≥ since). */
  since: Date;
}

/**
 * Read-only daily status for the internal beta: counts only (no ids, names or content).
 * `discrepancy` compares FLOW's committed quota with LINE's own consumption for the month —
 * a growing difference is a stop condition (unexpected quota use).
 */
export async function productionStatus(
  store: Store,
  reader: LineMessagingReader | null,
  input: ProductionStatusInput,
) {
  const control = await store.getControl();
  const session = `${input.label}-${input.month}`;
  const sinceCounts = await store.countDeliveries({ fireFrom: input.since });
  const sessionCost = await store.sumLiveSessionCost(session, [
    'CLAIMED',
    'SENDING',
    'ACCEPTED',
    'DELIVERY_UNCERTAIN',
    'RETRY_PENDING',
  ]);
  const all = await store.countDeliveries({});
  const ledger = await store.getQuotaMonth(input.month);
  const breakers = (
    await store.listAudit({ resourceTypes: ['notification_control'], limit: 50 })
  ).filter(
    (a) =>
      a.createdAt >= input.since &&
      ['circuit-breaker', 'monitor'].includes((a.metadata as { kind?: string } | null)?.kind ?? ''),
  ).length;
  const cohort = await store.countActiveCohortMembers(input.label);
  let line: { limit: number | null; used: number | null } | 'unavailable' | null = null;
  if (reader)
    try {
      const [q, c] = await Promise.all([reader.getQuota(), reader.getConsumption()]);
      line = { limit: q.value ?? null, used: c.totalUsage };
    } catch {
      line = 'unavailable';
    }
  const committed = ledger?.committedTotal ?? null;
  return {
    control: control ? { state: control.state, version: control.version } : null,
    session,
    /** Label-scoped cost (audit metadata). The budget is the month ledger (`monthUsed`). */
    sessionCost,
    /** AUD-001: what the monthly FLOW budget is checked against (every label and mode). */
    monthUsed: ledger ? ledger.committedTotal + ledger.reserved : 0,
    /** AUD-003: ACTIVE owner-approved participants of this label. */
    cohort,
    since: input.since.toISOString(),
    deliveriesSince: sinceCounts,
    uncertainTotal: all.DELIVERY_UNCERTAIN ?? 0,
    inFlight: (all.CLAIMED ?? 0) + (all.SENDING ?? 0) + (all.RETRY_PENDING ?? 0),
    ledger: ledger ? { committedTotal: ledger.committedTotal, reserved: ledger.reserved } : null,
    line,
    discrepancy:
      line && typeof line === 'object' && line.used !== null && committed !== null
        ? line.used - committed
        : null,
    circuitBreakerTripsSince: breakers,
    at: input.now.toISOString(),
  };
}
