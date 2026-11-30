/** EP05 deployment target and activation policy — runs anywhere (no database connection). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertDatabaseTarget, assertDestructiveAllowed, DbGuardError } from '../src/db/guard.js';
import {
  assertDeploymentSecretFile,
  assertDeploymentTarget,
  checkConnectionFacts,
  checkGrants,
  type ConnectionFacts,
  DeploymentPolicyError,
  resolveDeploymentPolicy,
  resolveRuntimeTarget,
} from '../src/deployment/policy.js';
import { openRuntimeStore } from '../src/deployment/runtime.js';
import { MemoryStore } from '../src/store/memory.js';
import { assertCanaryDestinations } from '../src/worker-runtime.js';

const HOST = 'S2A-SERVER';
const SECRET = 's3cr3t-value';
const url = (user: string, db: string, host = '127.0.0.1', port = 3306) =>
  `mysql://${user}:${SECRET}@${host}:${port}/${db}`;
const prodEnv = {
  NODE_ENV: 'production',
  FLOW_DEPLOYMENT: 'production',
  FLOW_DEPLOYMENT_HOST: HOST,
  FLOW_DB_EXPECTED_HOST: '127.0.0.1',
  FLOW_DB_EXPECTED_PORT: '3306',
};

describe('EP05 deployment target policy', () => {
  it('accepts the authorized production target only with the full production policy', () => {
    const p = resolveDeploymentPolicy(prodEnv, 'runtime', 's2a-server');
    assert.equal(p.database, 'pdabliss_flow');
    assert.equal(p.expectedUser, 'flow_prod_app');
    assert.equal(
      assertDeploymentTarget(url('flow_prod_app', 'pdabliss_flow'), p).database,
      'pdabliss_flow',
    );
    assert.equal(
      assertDeploymentTarget(url('flow_prod_app', 'pdabliss_flow', 'localhost'), p).host,
      '127.0.0.1',
    );
    const m = resolveDeploymentPolicy(prodEnv, 'migrate', HOST);
    assert.doesNotThrow(() => assertDeploymentTarget(url('flow_prod_migrate', 'pdabliss_flow'), m));
    const r = resolveDeploymentPolicy(
      { ...prodEnv, FLOW_DEPLOYMENT: 'rehearsal' },
      'runtime',
      HOST,
    );
    assert.doesNotThrow(() =>
      assertDeploymentTarget(url('flow_reh_app', 'pdabliss_flow_rehearsal'), r),
    );
  });

  it('rejects wrong database, host, port, account purpose and URL tricks', () => {
    const p = resolveDeploymentPolicy(prodEnv, 'runtime', HOST);
    const bad = [
      url('flow_prod_app', 'pdabliss_flow_dev'),
      url('flow_prod_app', 'pdabliss_flow_rehearsal'),
      url('flow_prod_app', 'pdabliss_flow2'),
      url('flow_prod_app', 'PDABLISS_FLOW'),
      url('flow_prod_app', 's2_payroll'),
      url('flow_prod_app', 'pdabliss_flow', '10.0.0.5'),
      url('flow_prod_app', 'pdabliss_flow', 'db.example.com'),
      url('flow_prod_app', 'pdabliss_flow', '127.0.0.1', 3307),
      url('flow_prod_migrate', 'pdabliss_flow'), // DDL credential used as runtime
      url('flow_prod_backup', 'pdabliss_flow'),
      url('root', 'pdabliss_flow'),
      url('flow_reh_app', 'pdabliss_flow'), // rehearsal credential against production
      `${url('flow_prod_app', 'pdabliss_flow')}?database=s2_payroll`,
      'postgresql://flow_prod_app:x@127.0.0.1:5432/pdabliss_flow',
      undefined,
      '',
    ];
    for (const u of bad) {
      assert.throws(
        () => assertDeploymentTarget(u, p),
        DbGuardError,
        String(u?.replace(SECRET, '***')),
      );
      try {
        assertDeploymentTarget(u, p);
      } catch (e) {
        assert.ok(!(e as Error).message.includes(SECRET));
      }
    }
  });

  it('refuses missing or wrong runtime mode, unknown targets and other machines', () => {
    const cases: Record<string, string | undefined>[] = [
      { ...prodEnv, NODE_ENV: 'development' },
      { ...prodEnv, NODE_ENV: undefined },
      { ...prodEnv, FLOW_DEPLOYMENT: undefined },
      { ...prodEnv, FLOW_DEPLOYMENT: 'staging' },
      { ...prodEnv, FLOW_DEPLOYMENT: 'PRODUCTION' },
      { ...prodEnv, FLOW_DEPLOYMENT_HOST: undefined },
      { ...prodEnv, FLOW_DEPLOYMENT_HOST: 'CONDO-PC' },
      { ...prodEnv, FLOW_DB_EXPECTED_HOST: undefined },
      { ...prodEnv, FLOW_DB_EXPECTED_HOST: '0.0.0.0' },
      { ...prodEnv, FLOW_DB_EXPECTED_HOST: 'localhost-db' },
      { ...prodEnv, FLOW_DB_EXPECTED_PORT: undefined },
      { ...prodEnv, FLOW_DB_EXPECTED_PORT: '99999' },
    ];
    for (const env of cases)
      assert.throws(() => resolveDeploymentPolicy(env, 'runtime', HOST), DeploymentPolicyError);
  });

  it('NODE_ENV=production never falls back to the development database; deployment settings need production', () => {
    assert.equal(resolveRuntimeTarget(prodEnv, HOST).kind, 'deployment');
    assert.throws(
      () => resolveRuntimeTarget({ NODE_ENV: 'production' }, HOST),
      DeploymentPolicyError,
    );
    assert.throws(
      () => resolveRuntimeTarget({ ...prodEnv, FLOW_DB_PURPOSE: 'test' }, HOST),
      DeploymentPolicyError,
    );
    assert.throws(
      () => resolveRuntimeTarget({ NODE_ENV: 'development', FLOW_DEPLOYMENT: 'production' }, HOST),
      DeploymentPolicyError,
    );
    assert.throws(
      () => resolveRuntimeTarget({ NODE_ENV: 'test', FLOW_DEPLOYMENT_HOST: HOST }, HOST),
      DeploymentPolicyError,
    );
    // EP04 behaviour is unchanged for development and test.
    assert.deepEqual(resolveRuntimeTarget({}, HOST), {
      kind: 'dev',
      purpose: 'dev-runtime',
      expectedDatabase: 'pdabliss_flow_dev',
    });
    assert.equal(
      (
        resolveRuntimeTarget({ NODE_ENV: 'test', FLOW_DB_PURPOSE: 'test' }, HOST) as {
          purpose: string;
        }
      ).purpose,
      'test',
    );
  });

  it('test, shadow, development and destructive tools refuse every deployment database', () => {
    for (const db of ['pdabliss_flow', 'pdabliss_flow_rehearsal', 'pdabliss_flow_restore']) {
      for (const purpose of ['dev-runtime', 'dev-migrate', 'test', 'shadow'] as const)
        assert.throws(() => assertDatabaseTarget(url('flow_test', db), purpose), DbGuardError, db);
      assert.throws(() => assertDestructiveAllowed(url('flow_test', db)), DbGuardError, db);
      assert.throws(() => assertDestructiveAllowed(url('flow_prod_app', db)), DbGuardError, db);
    }
  });

  it('production requires an explicitly named, non-development secret file', () => {
    assert.throws(
      () => assertDeploymentSecretFile({}, 'C:\\x\\production.env'),
      DeploymentPolicyError,
    );
    assert.throws(
      () => assertDeploymentSecretFile({ FLOW_ENV_FILE: 'C:\\x\\production.env' }, null),
      DeploymentPolicyError,
    );
    assert.throws(
      () => assertDeploymentSecretFile({ FLOW_ENV_FILE: 'C:\\x\\dev.env' }, 'C:\\x\\dev.env'),
      DeploymentPolicyError,
    );
    assert.doesNotThrow(() =>
      assertDeploymentSecretFile(
        { FLOW_ENV_FILE: 'C:\\x\\production\\production.env' },
        'C:\\x\\production\\production.env',
      ),
    );
  });

  it('a deployment start refuses before connecting when configuration is incomplete', async () => {
    await assert.rejects(
      openRuntimeStore({
        env: { ...prodEnv, DATABASE_URL: url('flow_prod_app', 'pdabliss_flow') },
        processEnv: {},
        secretFile: null,
        requireControl: true,
        hostname: HOST,
      }),
      DeploymentPolicyError,
    );
    await assert.rejects(
      openRuntimeStore({
        env: { ...prodEnv },
        processEnv: { FLOW_ENV_FILE: 'C:\\x\\production.env' },
        secretFile: 'C:\\x\\production.env',
        requireControl: true,
        hostname: HOST,
      }),
      /DATABASE_URL is required/,
    );
    await assert.rejects(
      openRuntimeStore({
        env: { ...prodEnv, DATABASE_URL: url('flow_prod_app', 'pdabliss_flow') },
        processEnv: { FLOW_ENV_FILE: 'C:\\x\\production.env' },
        secretFile: 'C:\\x\\production.env',
        requireControl: true,
        hostname: 'OTHER-PC',
      }),
      DeploymentPolicyError,
    );
  });
});

describe('EP05 post-connection identity and least privilege', () => {
  const p = resolveDeploymentPolicy(prodEnv, 'runtime', HOST);
  const ok: ConnectionFacts = {
    database: 'pdabliss_flow',
    currentUser: 'flow_prod_app@localhost',
    timeZone: '+00:00',
    foreignKeyChecks: 1,
    serverHostname: 'S2A-SERVER',
    version: '12.3.3-MariaDB',
    grants: [
      "GRANT USAGE ON *.* TO `flow_prod_app`@`localhost` IDENTIFIED BY PASSWORD '*HASH'",
      'GRANT SELECT, INSERT, UPDATE, DELETE ON `pdabliss_flow`.* TO `flow_prod_app`@`localhost`',
    ],
  };

  it('accepts the verified identity', () => {
    assert.deepEqual(checkConnectionFacts(ok, p), []);
  });

  it('refuses each identity mismatch', () => {
    const variants: Partial<ConnectionFacts>[] = [
      { database: 'pdabliss_flow_dev' },
      { database: null },
      { currentUser: 'flow_prod_migrate@localhost' },
      { currentUser: 'flow_prod_app@%' },
      { currentUser: 'flow_prod_app@192.168.2.10' },
      { timeZone: 'SYSTEM' },
      { foreignKeyChecks: 0 },
      { version: '8.0.36' },
      { serverHostname: 'OTHER-DB' },
    ];
    for (const v of variants)
      assert.ok(checkConnectionFacts({ ...ok, ...v }, p).length > 0, JSON.stringify(v));
  });

  it('refuses excessive runtime privileges, other schemas, GRANT OPTION and roles', () => {
    const own = 'ON `pdabliss_flow`.* TO `flow_prod_app`@`localhost`';
    const variants = [
      [`GRANT ALL PRIVILEGES ${own}`],
      [`GRANT SELECT, INSERT, UPDATE, DELETE, CREATE ${own}`],
      [`GRANT SELECT, DROP ${own}`],
      [`GRANT SELECT ${own} WITH GRANT OPTION`],
      ['GRANT SELECT ON *.* TO `flow_prod_app`@`localhost`'],
      ['GRANT SELECT ON `s2_payroll`.* TO `flow_prod_app`@`localhost`', `GRANT SELECT ${own}`],
      ['GRANT `admin_role` TO `flow_prod_app`@`localhost`', `GRANT SELECT ${own}`],
      ['GRANT PROXY ON ``@`%` TO `flow_prod_app`@`localhost`', `GRANT SELECT ${own}`],
      ['GRANT USAGE ON *.* TO `flow_prod_app`@`localhost`'], // nothing on its own schema
    ];
    for (const grants of variants) assert.ok(checkGrants(grants, p).length > 0, grants.join(' | '));
  });

  it('allows schema DDL for the migration account only, and read-only grants for backup', () => {
    const m = resolveDeploymentPolicy(prodEnv, 'migrate', HOST);
    assert.deepEqual(
      checkGrants(
        ['GRANT ALL PRIVILEGES ON `pdabliss_flow`.* TO `flow_prod_migrate`@`localhost`'],
        m,
      ),
      [],
    );
    assert.ok(
      checkGrants(['GRANT ALL PRIVILEGES ON *.* TO `flow_prod_migrate`@`localhost`'], m).length > 0,
    );
    const b = resolveDeploymentPolicy(prodEnv, 'backup', HOST);
    assert.deepEqual(
      checkGrants(
        [
          'GRANT SELECT, LOCK TABLES, SHOW VIEW, TRIGGER, EVENT ON `pdabliss_flow`.* TO `flow_prod_backup`@`localhost`',
        ],
        b,
      ),
      [],
    );
    assert.ok(
      checkGrants(
        ['GRANT SELECT, INSERT ON `pdabliss_flow`.* TO `flow_prod_backup`@`localhost`'],
        b,
      ).length > 0,
    );
  });
});

describe('EP05 production canary destinations', () => {
  const now = new Date('2026-12-01T03:00:00Z');
  const base = {
    lineTargetId: `U${'a'.repeat(32)}`,
    label: 'x',
    workspaceId: null,
    userId: null,
    audienceSize: null,
    createdAt: now,
    updatedAt: now,
    lastEventAt: null,
  };
  const ids = {
    privateActive: '00000000-0000-4000-8000-000000000001',
    group: '00000000-0000-4000-8000-000000000002',
    disabled: '00000000-0000-4000-8000-000000000003',
    missing: '00000000-0000-4000-8000-000000000009',
  };

  it('accepts only existing ACTIVE private destinations (development allow-lists do not exist here)', async () => {
    const s = new MemoryStore();
    await s.createDestination({
      ...base,
      id: ids.privateActive,
      kind: 'PRIVATE_USER',
      status: 'ACTIVE',
    });
    await s.createDestination({
      ...base,
      id: ids.group,
      kind: 'GROUP',
      status: 'ACTIVE',
      lineTargetId: `C${'b'.repeat(32)}`,
    });
    await s.createDestination({
      ...base,
      id: ids.disabled,
      kind: 'PRIVATE_USER',
      status: 'DISABLED',
      lineTargetId: `U${'c'.repeat(32)}`,
    });
    await assert.doesNotReject(assertCanaryDestinations(s, new Set([ids.privateActive])));
    await assert.rejects(assertCanaryDestinations(s, new Set([ids.missing])), /does not exist/);
    await assert.rejects(assertCanaryDestinations(s, new Set([ids.group])), /group/);
    await assert.rejects(assertCanaryDestinations(s, new Set([ids.disabled])), /not ACTIVE/);
    await assert.rejects(
      assertCanaryDestinations(s, new Set([ids.privateActive, ids.group])),
      /group/,
    );
  });
});
