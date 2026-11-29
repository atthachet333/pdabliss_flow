#!/usr/bin/env node
/**
 * EP03 Phase A — guarded quarantine of the synthetic EP02 development records.
 *
 *   node scripts/ep03-cleanup.mjs                 dry run: runs every statement inside a
 *                                                 transaction, prints the counts, ROLLS BACK
 *   node scripts/ep03-cleanup.mjs --execute --confirm=<manifest hash>
 *                                                 same statements, COMMIT only when every
 *                                                 count equals the reviewed manifest
 *   node scripts/ep03-cleanup.mjs --verify        read-only post-cleanup verification
 *
 * Strategy (docs/EP03-DATA-CLEANUP.md): nothing is deleted. Synthetic records are cancelled,
 * series cancelled (no regeneration), the expired invitation revoked and the synthetic shared
 * workspace archived. Audit evidence, the OWNER, identities, sessions and the owner's personal
 * workspace are never touched. Records are selected by exact verified ids, never by name.
 *
 * Target: pdabliss_flow_dev only (DATABASE_URL from the external dev.env, loopback, checked
 * again with SELECT DATABASE()). Credentials are never printed.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(join(root, 'package.json'));
const mariadb = createRequire(require.resolve('@prisma/adapter-mariadb'))('mariadb');

/** Reviewed manifest (exact ids verified by the read-only inventory on 2026-11-29). */
export const MANIFEST = {
  database: 'pdabliss_flow_dev',
  oneOffAppointments: [
    'ccef3d96-3887-4b30-92a2-65ca12b7c869', // ทดสอบ Sally EP02
    '6e19560f-7ab6-4e7d-abd6-10c22ba8587e', // ประชุมทีม Test01
    '70868cda-69dc-49cb-a747-229e7b037bd5', // Private test05
  ],
  series: {
    '0e2f73cc-1f5c-4733-afca-97a940d86d11': 51, // ประชุมประจำสัปดาห์ Test02 (after FUTURE split)
    'b5fc7fbc-cd2c-4c4b-9123-c3a8439497c8': 2, // ประชุมประจำสัปดาห์ Test02 (before split, ENDED)
    'de3828f0-6085-4feb-99bb-0056f3f04751': 24, // ค่าอินเทอร์เน็ต Test03 (monthly bill)
    '28c2e0cc-aaab-439a-842b-40ba1097959a': 23, // ค่าใช้จ่ายสิ้นเดือน Test04 (month-end bill)
  },
  invitations: ['4664d94d-6ee3-4a2b-aa7f-d20a10967628'],
  workspace: '642c24d1-8d0c-40f6-aa0f-90deae360f37', // กลุ่มงานทดสอบ (synthetic records only)
  expected: { appointments: 103, rules: 208, series: 4, invitations: 1, workspaces: 1 },
};

export function manifestHash(m = MANIFEST) {
  return createHash('sha256').update(JSON.stringify(m)).digest('hex').slice(0, 12);
}

function devUrl() {
  const dir = process.env.FLOW_SECRET_DIR || join(homedir(), '.pdabliss', 'flow');
  const p = join(dir, 'dev.env');
  if (!existsSync(p)) throw new Error('dev.env not found in the external secret folder');
  const text = readFileSync(p, 'utf8');
  for (const line of (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/)) {
    const m = /^\s*DATABASE_URL\s*=\s*(.*?)\s*$/.exec(line);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, '$2');
  }
  throw new Error('DATABASE_URL missing in dev.env');
}

async function connect() {
  const u = new URL(devUrl());
  const db = decodeURIComponent(u.pathname.slice(1));
  if (db !== MANIFEST.database) throw new Error(`refusing: target is not ${MANIFEST.database}`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname))
    throw new Error('refusing: database is not on this computer');
  const c = await mariadb.createConnection({
    host: u.hostname === 'localhost' ? '127.0.0.1' : u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: db,
    connectTimeout: 5000,
    // DATETIME columns hold UTC. Without this the driver converts JS Dates with the local
    // (Asia/Bangkok) offset — the 2026-11-29 run stored its timestamps +7 h (documented in
    // docs/EP03-DATA-CLEANUP.md §5a; counts and states were unaffected).
    timezone: 'Z',
    initSql: "SET time_zone = '+00:00'",
  });
  const [who] = await c.query('SELECT DATABASE() AS db');
  if (who.db !== MANIFEST.database) {
    await c.end();
    throw new Error('refusing: connected database differs');
  }
  return c;
}

const n = (v) => Number(v ?? 0);

async function snapshot(c) {
  const q = async (sql, params = []) => (await c.query(sql, params))[0];
  const ids = Object.keys(MANIFEST.series);
  const owner = await q(
    "SELECT COUNT(*) n FROM users WHERE globalRole = 'OWNER' AND status = 'ACTIVE'",
  );
  const unrelated = await q(
    `SELECT COUNT(*) n FROM appointments WHERE id NOT IN (?) AND (seriesId IS NULL OR seriesId NOT IN (?))`,
    [MANIFEST.oneOffAppointments, ids],
  );
  const eligible = await q(
    `SELECT COUNT(*) n FROM reminder_rules r JOIN appointments a ON a.id = r.appointmentId
       WHERE r.status = 'SCHEDULED' AND (a.id IN (?) OR a.seriesId IN (?))`,
    [MANIFEST.oneOffAppointments, ids],
  );
  const activeSeries = await q(
    `SELECT COUNT(*) n FROM appointment_series WHERE id IN (?) AND status = 'ACTIVE'`,
    [ids],
  );
  const redeemable = await q(
    `SELECT COUNT(*) n FROM invitations WHERE id IN (?) AND status = 'ACTIVE'`,
    [MANIFEST.invitations],
  );
  const personal = await q(
    "SELECT COUNT(*) n FROM workspaces w JOIN users u ON u.id = w.personalOwnerId WHERE u.globalRole = 'OWNER' AND w.status = 'ACTIVE' AND w.kind = 'PERSONAL'",
  );
  const counts = {};
  for (const t of [
    'users',
    'line_identities',
    'sessions',
    'workspaces',
    'workspace_members',
    'line_destinations',
    'appointments',
    'appointment_series',
    'reminder_rules',
    'appointment_events',
    'audit_logs',
    'invitations',
    '_prisma_migrations',
  ])
    counts[t] = n((await q(`SELECT COUNT(*) n FROM \`${t}\``)).n);
  return {
    activeOwner: n(owner.n),
    ownerPersonalWorkspaceActive: n(personal.n),
    unrelatedAppointments: n(unrelated.n),
    syntheticEligibleRules: n(eligible.n),
    syntheticActiveSeries: n(activeSeries.n),
    redeemableSyntheticInvitations: n(redeemable.n),
    rowCounts: counts,
  };
}

async function verifySelection(c) {
  const problems = [];
  const [one] = await c.query(
    'SELECT COUNT(*) n FROM appointments WHERE id IN (?) AND seriesId IS NULL',
    [MANIFEST.oneOffAppointments],
  );
  if (n(one.n) !== MANIFEST.oneOffAppointments.length) problems.push('one-off appointment ids');
  for (const [id, expected] of Object.entries(MANIFEST.series)) {
    const [r] = await c.query('SELECT COUNT(*) n FROM appointments WHERE seriesId = ?', [id]);
    if (n(r.n) !== expected)
      problems.push(`series ${id.slice(0, 8)} has ${n(r.n)} (expected ${expected})`);
  }
  const [ws] = await c.query(
    `SELECT COUNT(*) n FROM appointments WHERE workspaceId = ? AND id NOT IN (?) AND (seriesId IS NULL OR seriesId NOT IN (?))`,
    [MANIFEST.workspace, MANIFEST.oneOffAppointments, Object.keys(MANIFEST.series)],
  );
  if (n(ws.n) !== 0) problems.push('synthetic workspace contains unrelated appointments');
  const [kind] = await c.query('SELECT kind FROM workspaces WHERE id = ?', [MANIFEST.workspace]);
  if (!kind || kind.kind === 'PERSONAL')
    problems.push('workspace is not the synthetic shared workspace');
  return problems;
}

async function apply(c, now) {
  const series = Object.keys(MANIFEST.series);
  const appts = `(id IN (?) OR seriesId IN (?))`;
  const p = [MANIFEST.oneOffAppointments, series];
  const result = {};
  result.rules = (
    await c.query(
      `UPDATE reminder_rules SET status = 'CANCELLED', calculatedAt = ?
         WHERE status <> 'CANCELLED' AND appointmentId IN (SELECT id FROM appointments WHERE ${appts})`,
      [now, ...p],
    )
  ).affectedRows;
  // Rules already CANCELLED count towards the expected total so the check stays exact.
  const [already] = await c.query(
    `SELECT COUNT(*) n FROM reminder_rules WHERE appointmentId IN (SELECT id FROM appointments WHERE ${appts})`,
    p,
  );
  result.rulesTotal = n(already.n);
  result.appointments = (
    await c.query(
      `UPDATE appointments SET status = 'CANCELLED', cancelledAt = COALESCE(cancelledAt, ?),
         updatedAt = ?, version = version + 1 WHERE ${appts}`,
      [now, now, ...p],
    )
  ).affectedRows;
  result.series = (
    await c.query(
      `UPDATE appointment_series SET status = 'CANCELLED', updatedAt = ?, version = version + 1 WHERE id IN (?)`,
      [now, series],
    )
  ).affectedRows;
  result.invitations = (
    await c.query(
      `UPDATE invitations SET status = 'REVOKED', revokedAt = COALESCE(revokedAt, ?) WHERE id IN (?) AND status <> 'REDEEMED'`,
      [now, MANIFEST.invitations],
    )
  ).affectedRows;
  result.workspaces = (
    await c.query(
      `UPDATE workspaces SET status = 'ARCHIVED', archivedAt = COALESCE(archivedAt, ?), updatedAt = ?, version = version + 1
         WHERE id = ? AND kind <> 'PERSONAL'`,
      [now, now, MANIFEST.workspace],
    )
  ).affectedRows;
  await c.query(
    `INSERT INTO audit_logs (id, actorUserId, action, resourceType, resourceId, workspaceId, metadata, correlationId, createdAt)
       VALUES (?, NULL, 'ep03.synthetic_quarantine', 'maintenance', NULL, NULL, ?, ?, ?)`,
    [
      randomUUID(),
      JSON.stringify({
        appointments: result.appointments,
        reminderRules: result.rulesTotal,
        series: result.series,
        invitations: result.invitations,
        workspaces: result.workspaces,
        manifest: manifestHash(),
      }),
      `ep03-cleanup-${manifestHash()}`,
      now,
    ],
  );
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const verifyOnly = args.includes('--verify');
  const confirm = args.find((a) => a.startsWith('--confirm='))?.slice('--confirm='.length);
  const hash = manifestHash();
  const c = await connect();
  try {
    console.log(
      `ep03-cleanup: target ${MANIFEST.database} (credentials not shown), manifest ${hash}`,
    );
    if (verifyOnly) {
      console.log(JSON.stringify({ mode: 'verify', ...(await snapshot(c)) }, null, 2));
      return;
    }
    if (execute && confirm !== hash) {
      console.error(
        `ep03-cleanup: --execute requires --confirm=${hash} (the reviewed manifest hash)`,
      );
      process.exitCode = 2;
      return;
    }
    const before = await snapshot(c);
    await c.beginTransaction();
    let committed = false;
    try {
      const problems = await verifySelection(c);
      if (problems.length) throw new Error(`selection mismatch: ${problems.join('; ')}`);
      const now = new Date();
      const r = await apply(c, now);
      const e = MANIFEST.expected;
      const mismatch =
        r.appointments !== e.appointments ||
        r.rulesTotal !== e.rules ||
        r.series !== e.series ||
        r.invitations !== e.invitations ||
        r.workspaces !== e.workspaces;
      const after = await snapshot(c);
      const unchangedTables = [
        'users',
        'line_identities',
        'sessions',
        'workspaces',
        'workspace_members',
        'line_destinations',
        'appointments',
        'appointment_series',
        'reminder_rules',
        'appointment_events',
        'invitations',
        '_prisma_migrations',
      ].every((t) => after.rowCounts[t] === before.rowCounts[t]);
      const report = {
        mode: execute ? 'execute' : 'dry-run',
        affected: r,
        expected: e,
        countsMatch: !mismatch,
        noRowsDeleted:
          unchangedTables && after.rowCounts.audit_logs === before.rowCounts.audit_logs + 1,
        before: { ...before, rowCounts: undefined },
        after: { ...after, rowCounts: undefined },
        rowCounts: after.rowCounts,
      };
      console.log(JSON.stringify(report, null, 2));
      if (
        mismatch ||
        !report.noRowsDeleted ||
        after.syntheticEligibleRules !== 0 ||
        after.syntheticActiveSeries !== 0 ||
        after.redeemableSyntheticInvitations !== 0 ||
        after.activeOwner !== 1 ||
        after.ownerPersonalWorkspaceActive !== 1 ||
        after.unrelatedAppointments !== before.unrelatedAppointments
      )
        throw new Error('post-condition failed — rolled back');
      if (execute) {
        await c.commit();
        committed = true;
        console.log('ep03-cleanup: COMMITTED');
      } else {
        console.log('ep03-cleanup: dry run — ROLLED BACK (nothing changed)');
      }
    } finally {
      if (!committed) await c.rollback();
    }
  } finally {
    await c.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(`ep03-cleanup: ${e instanceof Error ? e.message : 'failed'}`);
    process.exitCode = 1;
  });
}
