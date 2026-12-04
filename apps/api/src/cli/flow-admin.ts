/**
 * LOCAL owner/admin tool (EP02). Initial setup and emergency recovery only — ordinary users
 * are approved in the mobile Owner Console. There is no HTTP equivalent by design.
 *
 *   npm run admin -- import-ep01-owner [--allow-additional-owner]
 *   npm run admin -- owners
 *   npm run admin -- promote-owner <user-uuid> --confirm      (emergency recovery)
 *   npm run admin -- recent-signins                            (new workstation bootstrap, step 1)
 *   npm run admin -- bootstrap-owner <user-uuid> --confirm     (new workstation bootstrap, step 2)
 *   flow-admin canary-preflight --destination <uuid> --session <s> --cap <n> --until <iso>   (EP05, read-only)
 *   flow-admin canary-status --destination <uuid> --session <s> --since <iso> [--line]       (EP05, read-only)
 *   flow-admin monitor [--facts <host-facts.json>] [--alerts] [--reserve <n>]   (EP05 FLOW monitor:
 *       writes check rows/incidents, contains CRITICAL with an audited EMERGENCY_STOP; --alerts
 *       sends owner alerts only when FLOW_MONITOR_ALERTS=owner-approved:monitor-alerts)
 *
 * New-workstation bootstrap (no EP01 access file available): the owner opens FLOW from LINE
 * once — LINE verifies the identity server-side and FLOW records a NEW account. Within 30
 * minutes, `recent-signins` lists those accounts with a masked LINE user ID; the owner compares
 * it with "Your user ID" in the LINE Developers console and runs `bootstrap-owner`. It refuses
 * when an active owner already exists, and never accepts a typed LINE id or a display name.
 *
 * Reads DATABASE_URL from the external secret file (guarded: pdabliss_flow_dev on this
 * computer). Output never shows full LINE ids, secrets or connection strings.
 */
import { copyFileSync, existsSync } from 'node:fs';
import { quotaMonthKey } from '@flow/shared';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileAccessStore, maskUserId } from '../auth/access.js';
import { loadSecretFile, mergeEnv, SecretFileError } from '../config/secret-file.js';
import { ApiError, UUID_RE } from '../core/context.js';
import { DbGuardError } from '../db/guard.js';
import { DeploymentPolicyError } from '../deployment/policy.js';
import { canaryPreflight, canaryStatus } from '../deployment/canary.js';
import { productionPreflight, productionStatus } from '../deployment/production.js';
import { openRuntimeStore, RuntimeStartError } from '../deployment/runtime.js';
import { audit } from '../domain/audit.js';
import { importOwner } from '../domain/identity.js';
import { createLineMessagingReader } from '../line/messaging.js';
import { createLinePushClient } from '../line/outbound.js';
import { MONITOR_ALERT_APPROVAL, sendOwnerAlerts } from '../ops/alerts.js';
import { type HostFacts, runMonitor } from '../ops/monitor.js';
import { readFileSync } from 'node:fs';
import { defaultControl } from '../notifications/engine.js';
import type { PrismaStore } from '../store/prisma.js';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const BOOTSTRAP_WINDOW_MS = 30 * 60_000;

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
}

async function main(): Promise<number> {
  let env: Record<string, string | undefined>;
  let dir: string;
  let secretFile: string | null;
  try {
    const secrets = loadSecretFile({ projectRoot: PROJECT_ROOT });
    dir = secrets.dir;
    secretFile = secrets.file;
    env = mergeEnv(secrets.values, process.env, secrets.dir);
  } catch (err) {
    console.error(err instanceof SecretFileError ? err.message : 'Could not read the secret file.');
    return 1;
  }
  const args = process.argv.slice(2);
  const command = args.find((a) => !a.startsWith('--'));
  let store: PrismaStore;
  let deployment: string | null = null;
  try {
    // Same target resolution as the API and the worker: development by default, or an explicit
    // host-bound deployment target under NODE_ENV=production (EP05). The control row is NOT
    // required here so that control-init can create it.
    const opened = await openRuntimeStore({
      env,
      processEnv: process.env,
      secretFile,
      requireControl: false,
    });
    if (!opened) {
      console.error('Database is not configured.');
      return 1;
    }
    store = opened.store;
    deployment = opened.target.kind === 'deployment' ? opened.target.policy.target : null;
  } catch (err) {
    console.error(
      err instanceof DbGuardError ||
        err instanceof DeploymentPolicyError ||
        err instanceof RuntimeStartError
        ? err.message
        : 'Database is not configured.',
    );
    return 1;
  }
  if (deployment)
    console.log(`flow-admin: ${deployment} deployment database (credentials not shown)`);
  try {
    switch (command) {
      case 'control-status': {
        const c = await store.getControl();
        console.log(
          c
            ? `control ${c.state}  version ${c.version}  changed ${c.changedAt?.toISOString() ?? 'never'}`
            : 'control NOT INITIALISED (a deployment runtime refuses to start)',
        );
        return 0;
      }
      case 'control-init': {
        // Idempotent: creates the persistent control row as EMERGENCY_STOP only when absent.
        // An existing row is never changed here (state changes belong to the Owner Console).
        if (!args.includes('--confirm')) {
          console.error('Usage: control-init --confirm   (creates EMERGENCY_STOP if missing)');
          return 2;
        }
        const existing = await store.getControl();
        if (existing) {
          console.log(`control already initialised: ${existing.state} (unchanged)`);
          return existing.state === 'EMERGENCY_STOP' || !deployment ? 0 : 3;
        }
        const now = new Date();
        const row = await store.ensureControl({
          ...defaultControl(now),
          state: 'EMERGENCY_STOP',
          reason: 'EP05 initial deployment state',
          changedAt: now,
        });
        await audit(store, {
          actorUserId: null,
          action: 'notification.control.initialised',
          resourceType: 'notification_control',
          resourceId: row.id,
          meta: { status: row.state, kind: 'flow-admin' },
          at: now,
        });
        console.log(`control initialised: ${row.state}`);
        return row.state === 'EMERGENCY_STOP' ? 0 : 3;
      }
      case 'emergency-stop': {
        // Incident containment (EP05 rollback runbook): stop all new dispatch from the server
        // console, even when the web Owner Console is unavailable. Never resumes anything.
        if (!args.includes('--confirm')) {
          console.error('Usage: emergency-stop --confirm   (sets EMERGENCY_STOP; never resumes)');
          return 2;
        }
        const now = new Date();
        let c = await store.getControl();
        if (!c) {
          c = await store.ensureControl({
            ...defaultControl(now),
            state: 'EMERGENCY_STOP',
            reason: 'Emergency stop from the server console',
            changedAt: now,
          });
        } else if (c.state !== 'EMERGENCY_STOP') {
          const updated = await store.updateControl(c.version, {
            state: 'EMERGENCY_STOP',
            reason: 'Emergency stop from the server console',
            changedByUserId: null,
            changedAt: now,
            updatedAt: now,
          });
          if (!updated) {
            console.error('The control changed concurrently. Run emergency-stop again.');
            return 1;
          }
          c = updated;
        }
        await audit(store, {
          actorUserId: null,
          action: 'notification.control.emergency_stop',
          resourceType: 'notification_control',
          resourceId: c.id,
          meta: { status: c.state, kind: 'flow-admin' },
          at: now,
        });
        console.log(`control ${c.state} (version ${c.version})`);
        return c.state === 'EMERGENCY_STOP' ? 0 : 1;
      }
      case 'deployment-state': {
        // Read-only, sanitized: counts and states only (no ids, names or LINE identifiers).
        const c = await store.getControl();
        const users = await store.listUsers({ limit: 500 });
        const byStatus: Record<string, number> = {};
        for (const u of users) byStatus[u.status] = (byStatus[u.status] ?? 0) + 1;
        console.log(
          JSON.stringify({
            deployment: deployment ?? 'development',
            control: c ? { state: c.state, version: c.version } : null,
            owners: users.filter((u) => u.globalRole === 'OWNER' && u.status === 'ACTIVE').length,
            users: byStatus,
            deliveries: await store.countDeliveries({}),
          }),
        );
        return 0;
      }
      case 'import-ep01-owner': {
        if (deployment) {
          console.error(
            'Refused: development identities are never imported into a deployment database. Use recent-signins + bootstrap-owner.',
          );
          return 1;
        }
        const ep01 = new FileAccessStore({ dir });
        const owners = ep01.listUsers().filter((u) => u.role === 'owner' && u.status === 'active');
        if (owners.length === 0) {
          console.error(
            'No active EP01 owner found in the external access file. Nothing imported.',
          );
          return 1;
        }
        if (owners.length > 1 && !args.includes('--allow-additional-owner')) {
          console.error(
            'The EP01 access file lists more than one active owner. Review it first (no changes made).',
          );
          return 1;
        }
        const accessFile = join(dir, 'access.json');
        const backup = join(dir, `access.ep01-backup-${stamp(new Date())}.json`);
        if (existsSync(accessFile)) {
          copyFileSync(accessFile, backup);
          console.log(
            'Backed up the EP01 access file next to the original (external secret folder).',
          );
        }
        for (const o of owners) {
          const r = await importOwner(
            store,
            {
              lineUserId: o.lineUserId,
              displayName: o.label ?? null,
              loginChannelId: env.LINE_LOGIN_CHANNEL_ID ?? 'unknown',
              allowAdditionalOwner: args.includes('--allow-additional-owner'),
            },
            new Date(),
          );
          console.log(`Owner ${maskUserId(o.lineUserId)}: ${r.outcome}.`);
        }
        console.log('Done. Sign in to FLOW from LINE — no new enrollment is needed.');
        return 0;
      }
      case 'owners': {
        const rows = await store.listUsers({ statuses: ['ACTIVE'], limit: 50 });
        const owners = rows.filter((u) => u.globalRole === 'OWNER');
        for (const u of owners) {
          const ident = await store.getIdentityByUserId(u.id);
          console.log(
            `owner  ${ident ? maskUserId(ident.lineUserId) : '(no LINE identity)'}  ${u.id}`,
          );
        }
        if (!owners.length) console.log('No active owner.');
        return 0;
      }
      case 'promote-owner': {
        const id = args.find((a) => UUID_RE.test(a));
        if (!id || !args.includes('--confirm')) {
          console.error('Usage: promote-owner <user-uuid> --confirm   (emergency recovery only)');
          return 2;
        }
        if (deployment && !args.includes('--deployment-recovery')) {
          console.error(
            'Refused on a deployment database without --deployment-recovery (an additional OWNER is an owner-approved recovery action).',
          );
          return 2;
        }
        const ident = await store.getIdentityByUserId(id);
        if (!ident) {
          console.error('User not found or has no LINE identity.');
          return 1;
        }
        const r = await importOwner(
          store,
          {
            lineUserId: ident.lineUserId,
            displayName: null,
            loginChannelId: ident.loginChannelId,
            allowAdditionalOwner: true,
          },
          new Date(),
        );
        console.log(`User ${maskUserId(ident.lineUserId)}: ${r.outcome}.`);
        return 0;
      }
      case 'recent-signins': {
        const since = Date.now() - BOOTSTRAP_WINDOW_MS;
        const rows = (await store.listUsers({ limit: 50 })).filter(
          (u) => (u.lastLoginAt?.getTime() ?? 0) >= since,
        );
        if (!rows.length)
          console.log(
            'No sign-ins in the last 30 minutes. Open FLOW from LINE first, then run this again.',
          );
        for (const u of rows) {
          const ident = await store.getIdentityByUserId(u.id);
          console.log(
            `${u.id}  ${ident ? maskUserId(ident.lineUserId) : '(no LINE identity)'}  ${u.status}/${u.globalRole}  signed in ${u.lastLoginAt?.toISOString()}`,
          );
        }
        console.log(
          'Compare the masked LINE user ID with "Your user ID" in the LINE Developers console before bootstrapping.',
        );
        return 0;
      }
      case 'bootstrap-owner': {
        const id = args.find((a) => UUID_RE.test(a));
        if (!id || !args.includes('--confirm')) {
          console.error(
            'Usage: bootstrap-owner <user-uuid> --confirm   (only when no active owner exists)',
          );
          return 2;
        }
        const user = await store.getUser(id);
        const ident = user ? await store.getIdentityByUserId(id) : null;
        if (!user || !ident) {
          console.error('User not found or has no verified LINE identity.');
          return 1;
        }
        if ((user.lastLoginAt?.getTime() ?? 0) < Date.now() - BOOTSTRAP_WINDOW_MS) {
          console.error(
            'This account has not signed in through LINE in the last 30 minutes. Open FLOW from LINE, then retry.',
          );
          return 1;
        }
        // allowAdditionalOwner=false: refuses with OWNER_EXISTS if any active owner exists.
        const r = await importOwner(
          store,
          {
            lineUserId: ident.lineUserId,
            displayName: null,
            loginChannelId: ident.loginChannelId,
            allowAdditionalOwner: false,
          },
          new Date(),
        );
        console.log(`User ${maskUserId(ident.lineUserId)}: ${r.outcome}. Reopen FLOW from LINE.`);
        return 0;
      }
      case 'production-preflight': {
        // EP05 internal beta (read-only): gates + quota + 7-day forecast. JSON on one line.
        const num = (name: string, def: number) => {
          const i = args.indexOf(`--${name}`);
          return i >= 0 ? Number(args[i + 1]) : def;
        };
        const monthlyBudget = num('budget', 150);
        const safetyReserve = num('reserve', 30);
        if (
          !Number.isInteger(monthlyBudget) ||
          monthlyBudget < 1 ||
          monthlyBudget > 300 ||
          !Number.isInteger(safetyReserve) ||
          safetyReserve < 0 ||
          safetyReserve > 150
        ) {
          console.error('Usage: production-preflight [--budget 1-300] [--reserve 0-150]');
          return 2;
        }
        const token = env.LINE_CHANNEL_ACCESS_TOKEN || null;
        const reader = token ? createLineMessagingReader({ accessToken: token }) : null;
        const li = args.indexOf('--label');
        const label = li >= 0 ? (args[li + 1] ?? '') : undefined;
        if (label !== undefined && !/^[a-z0-9-]{3,24}$/.test(label)) {
          console.error('production-preflight: --label must match [a-z0-9-]{3,24}');
          return 2;
        }
        const r = await productionPreflight(store, reader, {
          now: new Date(),
          monthlyBudget,
          safetyReserve,
          ...(label ? { label } : {}),
        });
        console.log(JSON.stringify({ ...r, at: new Date().toISOString() }));
        return r.ok ? 0 : 3;
      }
      case 'monitor': {
        // EP05 FLOW monitor (scheduled task). JSON on one line. Exit 0 = healthy/info,
        // 2 = warning or critical recorded (and contained), 1 = could not run.
        const fi = args.indexOf('--facts');
        let facts: HostFacts = {};
        if (fi >= 0) {
          try {
            facts = JSON.parse(readFileSync(args[fi + 1] ?? '', 'utf8').trimStart()) as HostFacts;
          } catch {
            console.error('monitor: host facts file unreadable');
            return 1;
          }
        }
        const ri = args.indexOf('--reserve');
        const reserve = ri >= 0 ? Number(args[ri + 1]) : 30;
        if (!Number.isInteger(reserve) || reserve < 0 || reserve > 150) {
          console.error('Usage: monitor [--facts <file>] [--alerts] [--reserve 0-150]');
          return 2;
        }
        const token = env.LINE_CHANNEL_ACCESS_TOKEN || null;
        const reader = token ? createLineMessagingReader({ accessToken: token }) : null;
        const now = new Date();
        const r = await runMonitor({ store, reader, now, facts });
        let external: unknown = { enabled: false, note: 'owner approval required' };
        if (args.includes('--alerts')) {
          if (env.FLOW_MONITOR_ALERTS !== MONITOR_ALERT_APPROVAL || !token || !reader)
            external = { enabled: false, note: 'not approved or no LINE token' };
          else
            external = {
              enabled: true,
              ...(await sendOwnerAlerts({
                store,
                pusher: createLinePushClient({ accessToken: token }),
                reader,
                now,
                alerts: r.alerts,
                safetyReserve: reserve,
              })),
            };
        }
        console.log(JSON.stringify({ ok: true, ...r, external }));
        return r.level === 'WARNING' || r.level === 'CRITICAL' ? 2 : 0;
      }
      case 'production-status': {
        // EP05 internal beta daily check (read-only, counts only). JSON on one line.
        const i = args.indexOf('--label');
        const label = i >= 0 ? (args[i + 1] ?? '') : '';
        const d = args.indexOf('--hours');
        const hours = d >= 0 ? Number(args[d + 1]) : 24;
        if (
          !/^[a-z0-9-]{3,24}$/.test(label) ||
          !Number.isInteger(hours) ||
          hours < 1 ||
          hours > 744
        ) {
          console.error('Usage: production-status --label <label> [--hours 1-744]');
          return 2;
        }
        const token = env.LINE_CHANNEL_ACCESS_TOKEN || null;
        const reader = token ? createLineMessagingReader({ accessToken: token }) : null;
        const now = new Date();
        console.log(
          JSON.stringify(
            await productionStatus(store, reader, {
              now,
              label,
              month: quotaMonthKey(now),
              since: new Date(now.getTime() - hours * 3_600_000),
            }),
          ),
        );
        return 0;
      }
      case 'canary-preflight':
      case 'canary-status': {
        // EP05 owner-approved canary (read-only; see deployment/canary.ts). JSON on one line.
        const opt = (name: string) => {
          const i = args.indexOf(`--${name}`);
          return i >= 0 ? args[i + 1] : undefined;
        };
        const destinationId = (opt('destination') ?? '').toLowerCase();
        const session = opt('session') ?? '';
        if (!UUID_RE.test(destinationId) || !/^[a-z0-9-]{3,40}$/.test(session)) {
          console.error(`Usage: ${command} --destination <uuid> --session <label> ...`);
          return 2;
        }
        const token = env.LINE_CHANNEL_ACCESS_TOKEN || null;
        const reader = token ? createLineMessagingReader({ accessToken: token }) : null;
        const now = new Date();
        if (command === 'canary-preflight') {
          const cap = Number(opt('cap'));
          const until = new Date(opt('until') ?? '');
          if (!Number.isInteger(cap) || cap < 1 || cap > 3 || Number.isNaN(until.getTime())) {
            console.error('Usage: canary-preflight ... --cap <1-3> --until <iso>');
            return 2;
          }
          const r = await canaryPreflight(store, reader, {
            destinationId,
            session,
            cap,
            until,
            now,
          });
          console.log(JSON.stringify(r));
          return r.ok ? 0 : 3;
        }
        const since = new Date(opt('since') ?? '');
        if (Number.isNaN(since.getTime())) {
          console.error('Usage: canary-status ... --since <iso>');
          return 2;
        }
        const r = await canaryStatus(store, {
          destinationId,
          session,
          since,
          month: quotaMonthKey(now),
        });
        let line: { quotaType: string; limit: number | null; used: number } | string | null = null;
        if (args.includes('--line')) {
          if (!reader) line = 'no token';
          else
            try {
              const [q, c] = await Promise.all([reader.getQuota(), reader.getConsumption()]);
              line = { quotaType: q.type, limit: q.value ?? null, used: c.totalUsage };
            } catch {
              line = 'unavailable';
            }
        }
        console.log(JSON.stringify({ ...r, line, at: now.toISOString() }));
        return 0;
      }
      default:
        console.error(
          'Commands: control-status | control-init --confirm | emergency-stop --confirm | deployment-state | import-ep01-owner [--allow-additional-owner] | owners | recent-signins | bootstrap-owner <user-uuid> --confirm | promote-owner <user-uuid> --confirm | canary-preflight ... | canary-status ... | production-preflight [--budget N] [--reserve N] | production-status --label L [--hours H]',
        );
        return 2;
    }
  } catch (err) {
    if (err instanceof ApiError) {
      console.error(`${err.code}: ${err.message}`);
      return 1;
    }
    console.error('Unexpected error (details withheld).');
    return 1;
  } finally {
    await store.close();
  }
}

process.exitCode = await main();
