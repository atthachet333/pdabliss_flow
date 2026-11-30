#!/usr/bin/env node
/**
 * EP05 guarded FLOW backup, verification, retention and isolated restore drill.
 * (scripts/ep04-backup.ps1 stays development/test-only.)
 *
 *   node scripts/flow-backup.mjs backup  --target production|rehearsal [--kind nightly|pre-migration|manual]
 *   node scripts/flow-backup.mjs verify  --meta <file.meta.json>
 *   node scripts/flow-backup.mjs restore-drill --meta <file.meta.json>
 *   node scripts/flow-backup.mjs prune   --target production|rehearsal          (nightly copies only)
 *   node scripts/flow-backup.mjs status  --target production|rehearsal
 * Options: --secret-dir <dir> (default %USERPROFILE%\.pdabliss\flow; required when run as SYSTEM)
 *          --backup-root <dir> (default D:\S2A_BACKUP\PDA_BLISS_FLOW)
 *          --maria-bin <dir> (default newest C:\Program Files\MariaDB*\bin)
 *
 * Safety:
 *  - Source credentials: <secret-dir>\<target>\backup.env BACKUP_DATABASE_URL, validated by the
 *    compiled deployment policy (role "backup": read-only account, exact database, loopback,
 *    host-bound) and re-verified after connecting (DATABASE(), CURRENT_USER(), @@hostname, grants).
 *  - mariadb-dump receives the password through an option file inside the protected secret
 *    directory (never on the command line) and dumps exactly ONE schema without CREATE DATABASE /
 *    USE statements, so a dump can never be replayed into another schema by accident.
 *  - Output: gzip + AES-256-GCM (key: <secret-dir>\<target>\backup.key, 32 random bytes, created
 *    once, ACL'd), SHA-256 of the encrypted artifact, sanitized metadata, last-run status file.
 *  - Retention deletes ONLY nightly artifacts of this target in this exact directory that match
 *    the strict FLOW naming pattern; keeps 14 daily + 8 weekly and never fewer than 3 copies.
 *  - Restore drill: ONLY into pdabliss_flow_restore with the flow_restore account (refused by
 *    every runtime guard, so no API/worker can ever run on it), notification control forced to
 *    EMERGENCY_STOP and queued deliveries counted, never dispatched. Never touches production.
 */
import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGunzip, createGzip } from 'node:zlib';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const NAME_RE =
  /^pdabliss_flow-(production|rehearsal)-(\d{8}T\d{6}Z)-(nightly|pre-migration|manual)\.sql\.gz\.enc$/;
const MIN_FREE_BYTES = 5 * 1024 ** 3;
const DUMP_TIMEOUT_MS = 30 * 60_000;
const RESTORE_DB = 'pdabliss_flow_restore';
const RESTORE_USER = 'flow_restore';

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const out = (o) => process.stdout.write(`${JSON.stringify(o, null, 2)}\n`);
class Refusal extends Error {}
const refuse = (m) => {
  throw new Refusal(m);
};
const sha256File = async (p) => {
  const h = createHash('sha256');
  await pipeline(createReadStream(p), h);
  return h.digest('hex');
};
const stamp = (d) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');

const secretDir = resolve(arg('secret-dir') ?? join(homedir(), '.pdabliss', 'flow'));
const backupRoot = resolve(arg('backup-root') ?? 'D:\\S2A_BACKUP\\PDA_BLISS_FLOW');

function mariaBin() {
  if (arg('maria-bin')) return arg('maria-bin');
  const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
  const dirs = readdirSync(pf)
    .filter((d) => /^MariaDB \d/.test(d))
    .sort()
    .reverse();
  if (!dirs.length) refuse('MariaDB client tools were not found');
  return join(pf, dirs[0], 'bin');
}

async function policyModule() {
  const p = join(root, 'apps', 'api', 'dist', 'deployment', 'policy.js');
  const s = join(root, 'apps', 'api', 'dist', 'config', 'secret-file.js');
  if (!existsSync(p) || !existsSync(s)) refuse('compiled API (apps/api/dist) is missing');
  return {
    policy: await import(pathToFileURL(p).href),
    secrets: await import(pathToFileURL(s).href),
  };
}

function mariadb() {
  const require = createRequire(import.meta.url);
  return createRequire(require.resolve('@prisma/adapter-mariadb'))('mariadb');
}

function readEnv(secrets, file) {
  if (!existsSync(file)) refuse(`configuration file missing: ${basename(file)}`);
  const reasons = secrets.unsafeSecretLocationReasons(dirname(file), { projectRoot: root });
  if (reasons.length) refuse(`unsafe secret location (${reasons.join(', ')})`);
  return secrets.parseEnvText(readFileSync(file, 'utf8'));
}

function restrictAcl(path, dir = false) {
  const me = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  const perm = dir ? '(OI)(CI)F' : 'F';
  const grants = ['/grant:r', `*S-1-5-18:${perm}`, '/grant:r', `*S-1-5-32-544:${perm}`];
  if (process.env.USERNAME && !/\$$/.test(process.env.USERNAME))
    grants.push('/grant:r', `${me}:${perm}`);
  execFileSync('icacls.exe', [path, '/inheritance:r', ...grants], { stdio: 'ignore' });
}

function ensureDir(p) {
  if (!existsSync(p)) {
    mkdirSync(p, { recursive: true });
    restrictAcl(p, true);
  }
  if (lstatSync(p).isSymbolicLink() || !lstatSync(p).isDirectory())
    refuse('backup directory must be a real directory');
  const repo = resolve(root).toLowerCase();
  if (resolve(p).toLowerCase().startsWith(repo))
    refuse('backups must be stored outside the repository');
}

/** Validated source for a deployment target (backup role). */
async function source(target) {
  const { policy: pm, secrets } = await policyModule();
  const env = readEnv(secrets, join(secretDir, target, `${target}.env`));
  const benv = readEnv(secrets, join(secretDir, target, 'backup.env'));
  const policy = pm.resolveDeploymentPolicy(
    { ...env, NODE_ENV: env.NODE_ENV },
    'backup',
    hostname(),
  );
  if (policy.target !== target) refuse('configuration belongs to a different target');
  const t = pm.assertDeploymentTarget(benv.BACKUP_DATABASE_URL, policy);
  return { pm, policy, t };
}

async function identity(conn, pm, policy) {
  const [row] = await conn.query(pm.IDENTITY_SQL);
  const grants = (await conn.query('SHOW GRANTS')).map((g) => String(Object.values(g)[0] ?? ''));
  const problems = pm.checkConnectionFacts(
    {
      database: row.db,
      currentUser: row.cu,
      timeZone: row.tz,
      foreignKeyChecks: Number(row.fk),
      serverHostname: row.host,
      version: row.version,
      grants,
    },
    policy,
  );
  if (problems.length) refuse(`connected database refused: ${problems.join('; ')}`);
  return row;
}

async function inventory(conn) {
  const tables = (
    await conn.query(
      "SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME",
    )
  ).map((r) => r.t);
  const rows = {};
  for (const t of tables) {
    if (!/^[A-Za-z0-9_]+$/.test(t)) refuse('unexpected table name');
    const [c] = await conn.query(`SELECT COUNT(*) AS n FROM \`${t}\``);
    rows[t] = Number(c.n);
  }
  const migrations = tables.includes('_prisma_migrations')
    ? (
        await conn.query(
          'SELECT migration_name AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
        )
      ).map((r) => r.n)
    : [];
  const [fk] = await conn.query(
    'SELECT COUNT(*) AS n FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()',
  );
  return { tables, rows, migrations, foreignKeys: Number(fk.n) };
}

function optionFile(dir, t) {
  const p = join(dir, `.flow-dump-${randomBytes(8).toString('hex')}.cnf`);
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  writeFileSync(
    p,
    `[client]\nuser="${esc(t.user)}"\npassword="${esc(t.password)}"\nhost=${t.host}\nport=${t.port}\ndefault-character-set=utf8mb4\n`,
    { encoding: 'ascii' },
  );
  return p; // inherits the protected secret-directory ACL
}

function loadKey(target, create) {
  const p = join(secretDir, target, 'backup.key');
  if (!existsSync(p)) {
    if (!create) refuse('backup key is missing');
    writeFileSync(p, `${randomBytes(32).toString('hex')}\n`, { encoding: 'ascii', flag: 'wx' });
  }
  const key = Buffer.from(readFileSync(p, 'ascii').trim(), 'hex');
  if (key.length !== 32) refuse('backup key is invalid');
  return { key, keyId: createHash('sha256').update(key).digest('hex').slice(0, 16) };
}

function currentRelease() {
  const p = 'D:\\S2A_PROJECT\\PDA_BLISS_FLOW\\CURRENT_RELEASE.txt';
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split(/[\\/]/).pop() : null;
}

function writeStatus(target, status) {
  try {
    const dir = join(backupRoot, target);
    if (existsSync(dir)) writeFileSync(join(dir, 'last-run.json'), JSON.stringify(status, null, 2));
  } catch {
    /* status is best-effort; the exit code is authoritative */
  }
}

// ───────────────────────── backup
async function backup() {
  const target = arg('target');
  const kind = arg('kind') ?? 'manual';
  if (!['production', 'rehearsal'].includes(target))
    refuse('--target must be production or rehearsal');
  if (!['nightly', 'pre-migration', 'manual'].includes(kind)) refuse('invalid --kind');
  const { pm, policy, t } = await source(target);
  const dir = join(backupRoot, target);
  ensureDir(backupRoot);
  ensureDir(dir);
  const free = statfsSync(dir);
  if (free.bavail * free.bsize < MIN_FREE_BYTES) refuse('less than 5 GB free on the backup volume');

  const { createConnection } = mariadb();
  const conn = await createConnection({
    host: t.host,
    port: t.port,
    user: t.user,
    password: t.password,
    database: t.database,
    connectTimeout: 5000,
    initSql: "SET time_zone = '+00:00'",
  });
  let id;
  let inv;
  try {
    id = await identity(conn, pm, policy);
    inv = await inventory(conn);
  } finally {
    await conn.end().catch(() => undefined);
  }

  const now = new Date();
  const name = `pdabliss_flow-${target}-${stamp(now)}-${kind}.sql.gz.enc`;
  if (!NAME_RE.test(name)) refuse('internal naming error');
  const tmp = join(dir, `${name}.partial`);
  const final = join(dir, name);
  const { key, keyId } = loadKey(target, true);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const cnf = optionFile(join(secretDir, target), t);
  const started = Date.now();
  const plainHash = createHash('sha256');
  let plainBytes = 0;
  try {
    const dump = spawn(
      join(mariaBin(), 'mariadb-dump.exe'),
      [
        `--defaults-extra-file=${cnf}`,
        '--single-transaction',
        '--quick',
        '--routines',
        '--triggers',
        '--events',
        '--hex-blob',
        '--no-tablespaces',
        '--skip-lock-tables',
        '--default-character-set=utf8mb4',
        '--tz-utc',
        t.database,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let stderr = '';
    dump.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-2000);
    });
    const timer = setTimeout(() => dump.kill(), DUMP_TIMEOUT_MS);
    const exited = new Promise((res) => dump.on('close', (code) => res(code)));
    const tap = new Transform({
      transform(chunk, _e, cb) {
        plainHash.update(chunk);
        plainBytes += chunk.length;
        cb(null, chunk);
      },
    });
    await pipeline(
      dump.stdout,
      tap,
      createGzip({ level: 6 }),
      cipher,
      createWriteStream(tmp, { flags: 'wx' }),
    );
    const code = await exited;
    clearTimeout(timer);
    if (code !== 0)
      refuse(
        `mariadb-dump failed (exit ${code}): ${stderr.replace(/password\S*/gi, '***').split(/\r?\n/)[0]}`,
      );
    if (plainBytes < 200) refuse('dump output is unexpectedly small');
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  } finally {
    rmSync(cnf, { force: true });
  }
  renameSync(tmp, final);
  const meta = {
    format: 'flow-backup/1',
    file: name,
    target,
    kind,
    database: t.database,
    createdAt: now.toISOString(),
    durationMs: Date.now() - started,
    sha256: await sha256File(final),
    bytes: statSync(final).size,
    plaintextSha256: plainHash.digest('hex'),
    plaintextBytes: plainBytes,
    encryption: {
      algorithm: 'aes-256-gcm',
      keyId,
      iv: iv.toString('hex'),
      authTag: cipher.getAuthTag().toString('hex'),
      compression: 'gzip',
    },
    server: { version: id.version, host: id.host },
    sourceHost: hostname(),
    release: currentRelease(),
    migrations: inv.migrations,
    tables: inv.tables,
    rowCounts: inv.rows,
    foreignKeys: inv.foreignKeys,
    consistency:
      'mariadb-dump --single-transaction (InnoDB consistent snapshot); rowCounts read just before the dump',
  };
  const metaPath = final.replace(/\.sql\.gz\.enc$/, '.meta.json');
  writeFileSync(metaPath, JSON.stringify(meta, null, 2), { flag: 'wx' });
  return {
    ok: true,
    meta: metaPath,
    file: name,
    sha256: meta.sha256,
    bytes: meta.bytes,
    durationMs: meta.durationMs,
    tables: inv.tables.length,
  };
}

// ───────────────────────── verify (checksum + decrypt + gunzip, no database)
async function decryptStream(meta, metaPath) {
  const artifact = join(dirname(metaPath), meta.file);
  if (!NAME_RE.test(meta.file) || !existsSync(artifact))
    refuse('backup artifact missing or misnamed');
  if ((await sha256File(artifact)) !== meta.sha256) refuse('backup checksum mismatch');
  const { key, keyId } = loadKey(meta.target, false);
  if (keyId !== meta.encryption.keyId) refuse('backup was encrypted with a different key');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(meta.encryption.iv, 'hex'));
  d.setAuthTag(Buffer.from(meta.encryption.authTag, 'hex'));
  return { artifact, decipher: d };
}

async function verify(metaPath) {
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const { artifact, decipher } = await decryptStream(meta, metaPath);
  const h = createHash('sha256');
  let n = 0;
  await pipeline(
    createReadStream(artifact),
    decipher,
    createGunzip(),
    new Transform({
      transform(c, _e, cb) {
        h.update(c);
        n += c.length;
        cb();
      },
    }),
  );
  if (h.digest('hex') !== meta.plaintextSha256 || n !== meta.plaintextBytes)
    refuse('decrypted content does not match');
  return {
    ok: true,
    file: meta.file,
    checksum: 'verified',
    decryption: 'verified (GCM tag)',
    plaintextBytes: n,
  };
}

// ───────────────────────── restore drill (isolated scratch only)
async function restoreDrill(metaPath) {
  const { policy: pm, secrets } = await policyModule();
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const env = readEnv(secrets, join(secretDir, 'restore.env'));
  const url = env.RESTORE_DATABASE_URL;
  // The restore target has its own fixed identity; the deployment policy is used only to parse.
  const u = new URL(url ?? 'invalid://');
  const t = {
    host: u.hostname === 'localhost' ? '127.0.0.1' : u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.slice(1)),
  };
  if (!['mysql:', 'mariadb:'].includes(u.protocol) || u.search || u.hash)
    refuse('invalid restore URL');
  if (t.database !== RESTORE_DB || t.user !== RESTORE_USER || t.host !== '127.0.0.1')
    refuse('restore drill target must be pdabliss_flow_restore with flow_restore on 127.0.0.1');
  if (t.database === meta.database) refuse('restore target equals the backup source');
  void pm;

  const started = Date.now();
  const verified = await verify(metaPath);
  const { createConnection } = mariadb();
  const conn = await createConnection({ ...t, connectTimeout: 5000, multipleStatements: false });
  try {
    const [row] = await conn.query('SELECT DATABASE() AS db, @@hostname AS host');
    if (row.db !== RESTORE_DB || String(row.host).toLowerCase() !== hostname().toLowerCase())
      refuse('connected restore target is not the isolated scratch database on this host');
    // Clear ONLY the scratch schema (FLOW-owned, never a source of truth).
    const old = (
      await conn.query(
        "SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'pdabliss_flow_restore'",
      )
    ).map((r) => r.t);
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const tb of old) {
      if (!/^[A-Za-z0-9_]+$/.test(tb)) refuse('unexpected table name in scratch');
      await conn.query(`DROP TABLE \`pdabliss_flow_restore\`.\`${tb}\``);
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally {
    await conn.end().catch(() => undefined);
  }

  const cnf = optionFile(secretDir, t);
  const restoreStarted = Date.now();
  try {
    const { artifact, decipher } = await decryptStream(meta, metaPath);
    const cli = spawn(
      join(mariaBin(), 'mariadb.exe'),
      [`--defaults-extra-file=${cnf}`, '--batch', RESTORE_DB],
      {
        stdio: ['pipe', 'ignore', 'pipe'],
        windowsHide: true,
      },
    );
    let stderr = '';
    cli.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-2000);
    });
    const exited = new Promise((res) => cli.on('close', (c) => res(c)));
    await pipeline(createReadStream(artifact), decipher, createGunzip(), cli.stdin);
    const code = await exited;
    if (code !== 0)
      refuse(
        `restore failed (exit ${code}): ${stderr.replace(/password\S*/gi, '***').split(/\r?\n/)[0]}`,
      );
  } finally {
    rmSync(cnf, { force: true });
  }
  const restoreMs = Date.now() - restoreStarted;

  const conn2 = await createConnection({ ...t, connectTimeout: 5000 });
  try {
    // Dispatch safety in the scratch copy: emergency stop, and count what would be eligible.
    let control = null;
    let queued = null;
    const names = (
      await conn2.query(
        'SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()',
      )
    ).map((r) => r.t);
    if (names.includes('notification_control')) {
      await conn2.query("UPDATE notification_control SET state = 'EMERGENCY_STOP'");
      control = (await conn2.query('SELECT state FROM notification_control')).map((r) => r.state);
    }
    if (names.includes('notification_deliveries')) {
      const [q] = await conn2.query(
        "SELECT COUNT(*) AS n FROM notification_deliveries WHERE status IN ('PENDING','CLAIMED','SENDING','RETRY_PENDING')",
      );
      queued = Number(q.n);
    }
    const inv = await inventory(conn2);
    const problems = [];
    if (JSON.stringify(inv.tables) !== JSON.stringify(meta.tables))
      problems.push('table inventory differs');
    if (JSON.stringify(inv.migrations) !== JSON.stringify(meta.migrations))
      problems.push('migration ledger differs');
    if (inv.foreignKeys !== meta.foreignKeys) problems.push('foreign key count differs');
    const rowDiffs = Object.keys(meta.rowCounts).filter(
      (k) => meta.rowCounts[k] !== inv.rows[k] && k !== 'notification_control',
    );
    const [chk] = await conn2.query('SELECT @@foreign_key_checks AS fk');
    const report = {
      ok: problems.length === 0,
      source: {
        database: meta.database,
        file: meta.file,
        createdAt: meta.createdAt,
        release: meta.release,
      },
      target: RESTORE_DB,
      checksum: verified.checksum,
      decryption: verified.decryption,
      tables: inv.tables.length,
      rowCountsMatch: rowDiffs.length === 0,
      rowCountDifferences: rowDiffs,
      migrations: inv.migrations.length,
      foreignKeys: inv.foreignKeys,
      foreignKeyChecks: Number(chk.fk),
      restoredControlState: control,
      restoredUndispatchedDeliveries: queued,
      dispatchSafety:
        'scratch database is refused by every runtime guard; control forced to EMERGENCY_STOP',
      restoreDurationMs: restoreMs,
      totalDrillMs: Date.now() - started,
      problems,
    };
    if (problems.length) refuse(`restore drill verification failed: ${problems.join('; ')}`);
    return report;
  } finally {
    await conn2.end().catch(() => undefined);
  }
}

// ───────────────────────── retention (nightly only, strict pattern, this directory only)
function prune(target) {
  const dir = join(backupRoot, target);
  if (!existsSync(dir)) return { ok: true, deleted: [] };
  const nightly = readdirSync(dir)
    .map((f) => ({ f, m: NAME_RE.exec(f) }))
    .filter((x) => x.m && x.m[1] === target && x.m[3] === 'nightly')
    .map((x) => ({ f: x.f, at: x.m[2] }))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
  const keep = new Set();
  const days = new Set();
  for (const b of nightly) {
    const day = b.at.slice(0, 8);
    if (days.size < 14 && !days.has(day)) {
      days.add(day);
      keep.add(b.f);
    }
  }
  const weeks = new Set();
  for (const b of nightly) {
    const d = new Date(`${b.at.slice(0, 4)}-${b.at.slice(4, 6)}-${b.at.slice(6, 8)}T00:00:00Z`);
    const week = Math.floor((d.getTime() / 86_400_000 + 3) / 7);
    if (weeks.size < 8 && !weeks.has(week)) {
      weeks.add(week);
      keep.add(b.f);
    }
  }
  const deleted = [];
  if (nightly.length - [...nightly].filter((b) => !keep.has(b.f)).length < 3)
    return { ok: true, deleted, kept: keep.size };
  for (const b of nightly) {
    if (keep.has(b.f)) continue;
    rmSync(join(dir, b.f), { force: true });
    rmSync(join(dir, b.f.replace(/\.sql\.gz\.enc$/, '.meta.json')), { force: true });
    deleted.push(b.f);
  }
  return { ok: true, deleted, kept: keep.size };
}

function status(target) {
  const dir = join(backupRoot, target);
  const metas = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.meta.json'))
        .sort()
    : [];
  const latest = metas.at(-1) ? JSON.parse(readFileSync(join(dir, metas.at(-1)), 'utf8')) : null;
  const ageH = latest ? (Date.now() - Date.parse(latest.createdAt)) / 3_600_000 : null;
  const last = existsSync(join(dir, 'last-run.json'))
    ? JSON.parse(readFileSync(join(dir, 'last-run.json'), 'utf8'))
    : null;
  return {
    ok: true,
    target,
    copies: metas.length,
    latest: latest
      ? { file: latest.file, createdAt: latest.createdAt, kind: latest.kind, bytes: latest.bytes }
      : null,
    latestAgeHours: ageH === null ? null : Math.round(ageH * 10) / 10,
    lastRun: last,
    health: !latest ? 'UNKNOWN' : ageH > 26 ? 'STALE' : last && !last.ok ? 'DEGRADED' : 'HEALTHY',
  };
}

const [cmd] = process.argv.slice(2);
const target = arg('target');
try {
  let r;
  if (cmd === 'backup') {
    r = await backup();
    if (arg('kind') === 'nightly') r.prune = prune(target);
    writeStatus(target, { ok: true, at: new Date().toISOString(), file: r.file });
  } else if (cmd === 'verify') r = await verify(resolve(arg('meta')));
  else if (cmd === 'restore-drill') r = await restoreDrill(resolve(arg('meta')));
  else if (cmd === 'prune') r = prune(target);
  else if (cmd === 'status') r = status(target);
  else refuse('usage: flow-backup.mjs backup|verify|restore-drill|prune|status');
  out(r);
} catch (e) {
  const msg =
    e instanceof Refusal
      ? e.message
      : `unexpected error (${e?.name ?? 'unknown'}: ${String(e?.message ?? '')
          .replace(/password\S*/gi, '***')
          .slice(0, 160)})`;
  if (cmd === 'backup' && target)
    writeStatus(target, { ok: false, at: new Date().toISOString(), error: msg });
  out({ ok: false, error: msg });
  process.exit(1);
}
