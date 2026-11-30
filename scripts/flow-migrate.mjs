#!/usr/bin/env node
/**
 * EP05 guarded deployment migration entry point (production and its isolated rehearsal).
 * scripts/db.mjs stays development/test-only and keeps refusing deployment databases.
 *
 *   node scripts/flow-migrate.mjs status --target production|rehearsal
 *   node scripts/flow-migrate.mjs deploy --target <t> --confirm <t> --release <40-hex sha>
 *                                        [--backup <backup-metadata.json>]
 *   node scripts/flow-migrate.mjs verify --target <t>
 *   (any command) [--out <file.json>]   also write the sanitized result to a file
 *
 * Rules (fail closed):
 *  - Configuration comes from the protected deployment file (FLOW_ENV_FILE, default
 *    %USERPROFILE%\.pdabliss\flow\<target>\<target>.env) and is validated by the same compiled
 *    policy as the runtime (apps/api/dist/deployment/policy.js): NODE_ENV=production, explicit
 *    FLOW_DEPLOYMENT, host binding, loopback host/port, the migration account for this target.
 *  - After connecting: DATABASE(), CURRENT_USER(), @@hostname, UTC session, foreign keys and
 *    SHOW GRANTS (no global privileges, no other schema).
 *  - The release must be identified: release-manifest.json commit == --release, and the
 *    committed migration files must match the manifest checksums exactly.
 *  - Refuses: tables without a migration ledger (unknown ownership), failed or rolled-back
 *    migrations (partial failure), applied migrations that are unknown locally or whose checksum
 *    differs (drift), pending migrations that sort before an applied one.
 *  - A database with applied migrations needs verified backup evidence (--backup) younger than
 *    12 hours for the same database before pending migrations are applied. An empty database
 *    records an empty-state baseline instead.
 *  - Only `prisma migrate deploy` is run. No reset, no push, no drift repair, no shadow writes.
 * Output never contains a URL, account password or LINE identifier.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const apiDir = join(root, 'apps', 'api');
const migrationsDir = join(apiDir, 'prisma', 'migrations');
const BACKUP_MAX_AGE_MS = 12 * 3_600_000;

const result = { tool: 'flow-migrate', ok: false, at: new Date().toISOString() };
let outFile = null;

function finish(code) {
  const text = JSON.stringify(result, null, 2);
  process.stdout.write(`${text}\n`);
  if (outFile) writeFileSync(outFile, `${text}\n`, { encoding: 'utf8' });
  process.exit(code);
}
function fail(msg, code = 1) {
  result.ok = false;
  result.error = msg;
  console.error(`flow-migrate: ${msg}`);
  finish(code);
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function loadDist() {
  const dist = join(apiDir, 'dist');
  const policyPath = join(dist, 'deployment', 'policy.js');
  const secretPath = join(dist, 'config', 'secret-file.js');
  if (!existsSync(policyPath) || !existsSync(secretPath))
    fail('the compiled API (apps/api/dist) is missing — build the release first');
  return {
    policy: await import(pathToFileURL(policyPath).href),
    secrets: await import(pathToFileURL(secretPath).href),
  };
}

function localMigrations() {
  return readdirSync(migrationsDir)
    .filter((d) => statSync(join(migrationsDir, d)).isDirectory())
    .sort()
    .map((name) => {
      const file = join(migrationsDir, name, 'migration.sql');
      if (!existsSync(file)) fail(`migration ${name} has no migration.sql`);
      return { name, sha256: sha256(readFileSync(file)) };
    });
}

function verifyRelease(local, releaseSha, required) {
  const manifestPath = join(root, 'release-manifest.json');
  if (!existsSync(manifestPath)) {
    if (required) fail('release-manifest.json is missing: deploy only from an identified release');
    return { verified: false, reason: 'no release manifest (source checkout)' };
  }
  const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!/^[0-9a-f]{40}$/.test(m.commit ?? '')) fail('release manifest has no valid commit');
  if (required && m.commit !== releaseSha)
    fail('the release manifest commit does not match --release');
  const expected = new Map((m.migrations ?? []).map((x) => [x.name, x.sha256]));
  if (expected.size !== local.length || local.some((x) => expected.get(x.name) !== x.sha256))
    fail('committed migration files do not match the release manifest');
  return { verified: true, commit: m.commit, releaseId: m.releaseId ?? null };
}

async function connect(target) {
  const require = createRequire(import.meta.url);
  const { createConnection } = createRequire(require.resolve('@prisma/adapter-mariadb'))('mariadb');
  return createConnection({
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password,
    database: target.database,
    connectTimeout: 5000,
    initSql: "SET time_zone = '+00:00'",
  });
}

async function inspect(conn, policyMod, policy, local) {
  const [row] = await conn.query(policyMod.IDENTITY_SQL);
  const grants = (await conn.query('SHOW GRANTS')).map((g) => String(Object.values(g)[0] ?? ''));
  const problems = policyMod.checkConnectionFacts(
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
  if (problems.length) fail(`connected ${policy.target} database refused: ${problems.join('; ')}`);
  const tables = (
    await conn.query(
      "SELECT TABLE_NAME AS t, ENGINE AS e, TABLE_COLLATION AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
    )
  ).map((t) => ({ name: t.t, engine: t.e, collation: t.c }));
  const hasLedger = tables.some((t) => t.name === '_prisma_migrations');
  const applied = hasLedger
    ? await conn.query(
        'SELECT migration_name AS name, checksum, finished_at AS finishedAt, rolled_back_at AS rolledBackAt FROM _prisma_migrations ORDER BY started_at, migration_name',
      )
    : [];
  const [schema] = await conn.query(
    'SELECT DEFAULT_CHARACTER_SET_NAME AS cs, DEFAULT_COLLATION_NAME AS co FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE()',
  );
  const [fk] = await conn.query(
    'SELECT COUNT(*) AS n FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()',
  );
  const localByName = new Map(local.map((m) => [m.name, m.sha256]));
  const appliedOk = applied.filter((a) => a.finishedAt && !a.rolledBackAt);
  const failed = applied.filter((a) => !a.finishedAt || a.rolledBackAt).map((a) => a.name);
  const unknown = appliedOk.filter((a) => !localByName.has(a.name)).map((a) => a.name);
  const checksumMismatch = appliedOk
    .filter((a) => localByName.has(a.name) && localByName.get(a.name) !== a.checksum)
    .map((a) => a.name);
  const appliedNames = new Set(appliedOk.map((a) => a.name));
  const pending = local.filter((m) => !appliedNames.has(m.name)).map((m) => m.name);
  const lastApplied = [...appliedNames].sort().at(-1);
  const outOfOrder = lastApplied ? pending.filter((n) => n < lastApplied) : [];
  const state = tables.length === 0 ? 'empty' : hasLedger ? 'managed' : 'unmanaged-tables-present';
  return {
    identity: {
      database: row.db,
      account: String(row.cu).split('@')[0],
      server: row.version,
      serverHost: row.host,
      sessionTimeZone: row.tz,
      foreignKeyChecks: Number(row.fk),
    },
    schema: { charset: schema?.cs ?? null, collation: schema?.co ?? null },
    state,
    tables: tables.map((t) => t.name),
    nonInnoDbOrNonUtf8mb4: tables
      .filter((t) => t.engine !== 'InnoDB' || !/^utf8mb4/.test(t.collation ?? ''))
      .map((t) => t.name),
    foreignKeys: Number(fk?.n ?? 0),
    applied: appliedOk.map((a) => a.name),
    pending,
    failed,
    unknown,
    checksumMismatch,
    outOfOrder,
  };
}

function problemsOf(s) {
  const p = [];
  if (s.state === 'unmanaged-tables-present')
    p.push('tables exist without a migration ledger (ownership unknown)');
  if (s.failed.length) p.push(`failed or rolled-back migrations: ${s.failed.join(', ')}`);
  if (s.unknown.length)
    p.push(`applied migrations unknown to this release: ${s.unknown.join(', ')}`);
  if (s.checksumMismatch.length)
    p.push(`applied migration checksum differs: ${s.checksumMismatch.join(', ')}`);
  if (s.outOfOrder.length)
    p.push(`pending migrations sort before applied ones: ${s.outOfOrder.join(', ')}`);
  if (s.schema.charset && s.schema.charset !== 'utf8mb4')
    p.push('schema default charset is not utf8mb4');
  if (s.nonInnoDbOrNonUtf8mb4.length)
    p.push(`tables not InnoDB/utf8mb4: ${s.nonInnoDbOrNonUtf8mb4.join(', ')}`);
  return p;
}

function verifyBackup(path, policy) {
  if (!path) fail('pending migrations on a database with data require --backup <metadata.json>');
  const metaPath = resolve(path);
  if (!existsSync(metaPath)) fail('backup metadata file not found');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  if (meta.database !== policy.database) fail('backup evidence is for a different database');
  const created = Date.parse(meta.createdAt ?? '');
  if (
    !Number.isFinite(created) ||
    Date.now() - created > BACKUP_MAX_AGE_MS ||
    created > Date.now() + 60_000
  )
    fail('backup evidence is missing a valid createdAt within the last 12 hours');
  const artifact = resolve(metaPath, '..', meta.file ?? '');
  if (!meta.file || !existsSync(artifact)) fail('backup artifact named by the metadata is missing');
  if (sha256(readFileSync(artifact)) !== meta.sha256)
    fail('backup artifact checksum does not match');
  return { file: meta.file, sha256: meta.sha256, createdAt: meta.createdAt };
}

async function main() {
  const [cmd] = process.argv.slice(2);
  const target = arg('target');
  outFile = arg('out') ? resolve(arg('out')) : null;
  if (!['status', 'deploy', 'verify'].includes(cmd ?? ''))
    fail('usage: flow-migrate.mjs status|deploy|verify --target production|rehearsal', 2);
  if (target !== 'production' && target !== 'rehearsal')
    fail('--target must be production or rehearsal', 2);
  result.command = cmd;
  result.target = target;

  const { policy: policyMod, secrets: secretMod } = await loadDist();
  const envFile =
    process.env.FLOW_ENV_FILE || join(homedir(), '.pdabliss', 'flow', target, `${target}.env`);
  let loaded;
  try {
    loaded = secretMod.loadSecretFile({
      projectRoot: root,
      env: { ...process.env, FLOW_ENV_FILE: envFile },
    });
  } catch (e) {
    fail(e instanceof Error ? e.message : 'secret file refused');
  }
  if (!loaded.file) fail(`the ${target} deployment configuration file was not found`);
  const env = { ...loaded.values, NODE_ENV: loaded.values.NODE_ENV };
  if (env.FLOW_DEPLOYMENT !== target)
    fail('the configuration file belongs to a different deployment target');
  let policy;
  let dbTarget;
  try {
    policy = policyMod.resolveDeploymentPolicy(env, 'migrate', hostname());
    dbTarget = policyMod.assertDeploymentTarget(env.DATABASE_MIGRATE_URL, policy);
  } catch (e) {
    fail(e instanceof Error ? e.message : 'deployment policy refused');
  }

  const local = localMigrations();
  result.migrations = local;
  result.release = verifyRelease(local, arg('release'), cmd === 'deploy');

  let conn;
  try {
    conn = await connect(dbTarget);
  } catch {
    fail(
      `could not connect to ${dbTarget.host}:${dbTarget.port}/${dbTarget.database} with the migration account`,
    );
  }
  try {
    const before = await inspect(conn, policyMod, policy, local);
    result.before = before;
    const problems = problemsOf(before);
    if (cmd !== 'deploy') {
      result.ok = problems.length === 0 && (cmd === 'status' || before.pending.length === 0);
      if (problems.length) result.problems = problems;
      if (cmd === 'verify' && before.pending.length)
        result.problems = [...(result.problems ?? []), 'pending migrations'];
      return finish(result.ok ? 0 : 3);
    }
    if (arg('confirm') !== target) fail(`deploy requires --confirm ${target}`, 2);
    if (problems.length) fail(`refusing to migrate: ${problems.join('; ')}`, 3);
    if (before.pending.length === 0) {
      result.ok = true;
      result.outcome = 'up-to-date (nothing applied)';
      return finish(0);
    }
    if (before.state === 'empty')
      result.emptyStateBaseline = { tables: 0, verifiedAt: new Date().toISOString() };
    else result.backup = verifyBackup(arg('backup'), policy);

    await conn.end();
    conn = null;
    const bin = join(root, 'node_modules', 'prisma', 'build', 'index.js');
    if (!existsSync(bin)) fail('Prisma CLI is not installed in this release');
    const childEnv = {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      USERPROFILE: process.env.USERPROFILE,
      CI: 'true',
      PRISMA_HIDE_UPDATE_MESSAGE: '1',
      FLOW_PRISMA_URL: env.DATABASE_MIGRATE_URL,
    };
    const started = Date.now();
    const run = spawnSync(process.execPath, [bin, 'migrate', 'deploy'], {
      cwd: apiDir,
      env: childEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    result.prisma = {
      exitCode: run.status,
      durationMs: Date.now() - started,
      // Prisma prints migration names and host:port/database, never the password; trimmed anyway.
      output: `${run.stdout ?? ''}${run.stderr ?? ''}`
        .split(/\r?\n/)
        .filter((l) => /migration|applied|database|Error|P\d{4}/i.test(l))
        .map((l) => l.replace(/mysql:\/\/[^@\s]+@/gi, 'mysql://***@'))
        .slice(0, 40),
    };
    conn = await connect(dbTarget);
    const after = await inspect(conn, policyMod, policy, local);
    result.after = after;
    const afterProblems = problemsOf(after);
    if (run.status !== 0 || afterProblems.length || after.pending.length) {
      result.problems = [
        ...afterProblems,
        ...(after.pending.length ? ['migrations still pending'] : []),
      ];
      fail(
        'migration did not complete cleanly — STOP: worker stays stopped; inspect before any retry',
        4,
      );
    }
    result.ok = true;
    result.outcome = `applied ${before.pending.length} migration(s)`;
    return finish(0);
  } finally {
    if (conn) await conn.end().catch(() => undefined);
  }
}

main().catch((e) => fail(`unexpected error (${e instanceof Error ? e.name : 'unknown'})`));
