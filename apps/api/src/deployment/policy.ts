/**
 * EP05 deployment target policy. This is the ONLY path by which a FLOW process may connect to a
 * deployment database (`pdabliss_flow` on the company server, or the isolated rehearsal
 * database `pdabliss_flow_rehearsal`). Development, test and shadow guards in ../db/guard.ts are
 * unchanged and keep refusing both names.
 *
 * A deployment target is accepted only when ALL of the following hold:
 *   - NODE_ENV=production (and only then: production never falls back to the dev database);
 *   - FLOW_DEPLOYMENT names the target explicitly (production | rehearsal);
 *   - FLOW_DEPLOYMENT_HOST equals this computer's name (the configuration is bound to the
 *     authorized company server and refuses to run on any other machine);
 *   - FLOW_DB_EXPECTED_HOST / FLOW_DB_EXPECTED_PORT are set, loopback, and equal the URL's host
 *     and port;
 *   - the URL names exactly the target's database and the account reserved for the role
 *     (runtime DML, migration DDL, backup read) — a credential cannot be used for another purpose;
 *   - after connecting, DATABASE(), CURRENT_USER(), @@hostname, the UTC session time zone,
 *     foreign-key checks and the account's actual grants are verified (verifyDeploymentIdentity).
 *
 * Nothing here prints a URL, user password or LINE identifier.
 */
import { DbGuardError, parseDatabaseUrl, type DbTarget } from '../db/guard.js';

export const DEPLOYMENT_DATABASES = {
  production: 'pdabliss_flow',
  rehearsal: 'pdabliss_flow_rehearsal',
} as const;

export type DeploymentTarget = keyof typeof DEPLOYMENT_DATABASES;
export type DeploymentRole = 'runtime' | 'migrate' | 'backup';

/** Accounts are fixed by target and role: a credential is accepted only for its own purpose. */
export const DEPLOYMENT_ACCOUNTS: Record<DeploymentTarget, Record<DeploymentRole, string>> = {
  production: {
    runtime: 'flow_prod_app',
    migrate: 'flow_prod_migrate',
    backup: 'flow_prod_backup',
  },
  rehearsal: { runtime: 'flow_reh_app', migrate: 'flow_reh_migrate', backup: 'flow_reh_backup' },
};

const LOOPBACK_LITERALS = new Set(['127.0.0.1', '::1']);

export interface DeploymentPolicy {
  target: DeploymentTarget;
  role: DeploymentRole;
  database: string;
  expectedUser: string;
  expectedHost: string;
  expectedPort: number;
  /** Expected `@@hostname` of the MariaDB server and `os.hostname()` of this process. */
  serverHostname: string;
}

export class DeploymentPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeploymentPolicyError';
  }
}

type Env = Record<string, string | undefined>;

/** Builds the policy for one role. Throws (never falls back) when anything is missing. */
export function resolveDeploymentPolicy(
  env: Env,
  role: DeploymentRole,
  hostname: string,
): DeploymentPolicy {
  if (env.NODE_ENV !== 'production')
    throw new DeploymentPolicyError('A deployment target requires NODE_ENV=production.');
  const target = env.FLOW_DEPLOYMENT;
  if (target !== 'production' && target !== 'rehearsal')
    throw new DeploymentPolicyError('FLOW_DEPLOYMENT must be "production" or "rehearsal".');
  const boundHost = (env.FLOW_DEPLOYMENT_HOST ?? '').trim();
  if (!boundHost) throw new DeploymentPolicyError('FLOW_DEPLOYMENT_HOST is required.');
  if (boundHost.toLowerCase() !== hostname.trim().toLowerCase())
    throw new DeploymentPolicyError(
      'FLOW_DEPLOYMENT_HOST does not match this computer. Deployment configuration is bound to the authorized server.',
    );
  const expectedHost = (env.FLOW_DB_EXPECTED_HOST ?? '').trim();
  if (!LOOPBACK_LITERALS.has(expectedHost))
    throw new DeploymentPolicyError(
      'FLOW_DB_EXPECTED_HOST must be the loopback address 127.0.0.1 (or ::1).',
    );
  const expectedPort = Number(env.FLOW_DB_EXPECTED_PORT);
  if (!Number.isInteger(expectedPort) || expectedPort < 1 || expectedPort > 65535)
    throw new DeploymentPolicyError('FLOW_DB_EXPECTED_PORT must be a valid port.');
  return {
    target,
    role,
    database: DEPLOYMENT_DATABASES[target],
    expectedUser: DEPLOYMENT_ACCOUNTS[target][role],
    expectedHost,
    expectedPort,
    serverHostname: hostname.trim(),
  };
}

/** Validates a URL against a resolved policy. Errors never echo the URL. */
export function assertDeploymentTarget(
  url: string | undefined,
  policy: DeploymentPolicy,
): DbTarget {
  const t = parseDatabaseUrl(url);
  const host = t.host.toLowerCase() === 'localhost' ? '127.0.0.1' : t.host.replace(/^\[|\]$/g, '');
  if (t.database !== policy.database)
    throw new DbGuardError(
      `Unexpected database for the ${policy.target} ${policy.role} role (expected "${policy.database}").`,
    );
  if (host !== policy.expectedHost)
    throw new DbGuardError(`The ${policy.target} database host is not the expected loopback host.`);
  if (t.port !== policy.expectedPort)
    throw new DbGuardError(`The ${policy.target} database port is not the expected port.`);
  if (t.user !== policy.expectedUser)
    throw new DbGuardError(
      `The ${policy.target} ${policy.role} connection must use the account reserved for that role.`,
    );
  return { ...t, host };
}

export type RuntimeTarget =
  | { kind: 'dev'; purpose: 'dev-runtime' | 'test'; expectedDatabase: string }
  | { kind: 'deployment'; policy: DeploymentPolicy; expectedDatabase: string };

/**
 * Chooses the runtime target for the API, worker and admin CLI. NODE_ENV=production can only
 * mean a deployment target; deployment settings without NODE_ENV=production are refused as
 * cross-purpose. The dev/test choice is exactly the EP04 behaviour.
 */
export function resolveRuntimeTarget(env: Env, hostname: string): RuntimeTarget {
  if (env.NODE_ENV === 'production') {
    if (env.FLOW_DB_PURPOSE)
      throw new DeploymentPolicyError(
        'FLOW_DB_PURPOSE is a test setting and is refused in production.',
      );
    const policy = resolveDeploymentPolicy(env, 'runtime', hostname);
    return { kind: 'deployment', policy, expectedDatabase: policy.database };
  }
  if (env.FLOW_DEPLOYMENT || env.FLOW_DEPLOYMENT_HOST)
    throw new DeploymentPolicyError(
      'Deployment settings (FLOW_DEPLOYMENT) are present without NODE_ENV=production. Refusing a cross-purpose start.',
    );
  return env.NODE_ENV === 'test' && env.FLOW_DB_PURPOSE === 'test'
    ? { kind: 'dev', purpose: 'test', expectedDatabase: 'pdabliss_flow_test' }
    : { kind: 'dev', purpose: 'dev-runtime', expectedDatabase: 'pdabliss_flow_dev' };
}

/**
 * Production processes must name their secret file explicitly; the developer default
 * (`%USERPROFILE%\.pdabliss\flow\dev.env`) is never used in production.
 */
export function assertDeploymentSecretFile(processEnv: Env, loadedFile: string | null): void {
  if (!processEnv.FLOW_ENV_FILE)
    throw new DeploymentPolicyError(
      'Production requires FLOW_ENV_FILE to name the protected deployment configuration file.',
    );
  if (!loadedFile)
    throw new DeploymentPolicyError(
      'The deployment configuration file named by FLOW_ENV_FILE was not found.',
    );
  if (/[\\/](dev|test)\.env$/i.test(loadedFile))
    throw new DeploymentPolicyError(
      'A development or test configuration file is refused in production.',
    );
}

// ───────────────────────── post-connection identity

export interface ConnectionFacts {
  database: string | null;
  currentUser: string | null;
  timeZone: string | null;
  foreignKeyChecks: number | null;
  serverHostname: string | null;
  version: string | null;
  grants: string[];
}

const FORBIDDEN_RUNTIME = [
  'ALL PRIVILEGES',
  'CREATE',
  'DROP',
  'ALTER',
  'INDEX',
  'REFERENCES',
  'GRANT OPTION',
  'TRIGGER',
  'EVENT',
  'EXECUTE',
  'LOCK TABLES',
  'CREATE ROUTINE',
  'ALTER ROUTINE',
  'CREATE VIEW',
];
const RUNTIME_ALLOWED = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
const BACKUP_ALLOWED = new Set(['SELECT', 'SHOW VIEW', 'TRIGGER', 'LOCK TABLES', 'EVENT']);

function grantPrivileges(
  line: string,
): { privileges: string[]; scope: string; withGrant: boolean } | null {
  const m = /^GRANT\s+(.+?)\s+ON\s+(\S+)\s+TO\s+/i.exec(line.trim());
  if (!m) return null;
  return {
    privileges: m[1]!.split(',').map((p) => p.trim().toUpperCase()),
    scope: m[2]!.replace(/`/g, ''),
    withGrant: /\bWITH\b.*\bGRANT\s+OPTION\b/i.test(line),
  };
}

/**
 * Least-privilege verification from `SHOW GRANTS`. Every role: no global privilege beyond
 * USAGE, no grant on any other schema, no GRANT OPTION. Runtime: DML only. Backup: read-only.
 * Migration: any schema-level DDL on its own schema only.
 */
export function checkGrants(lines: string[], policy: DeploymentPolicy): string[] {
  const problems: string[] = [];
  let ownSchema = false;
  for (const line of lines) {
    if (/^GRANT\s+PROXY\s/i.test(line.trim())) {
      problems.push('the account has a PROXY grant');
      continue;
    }
    const g = grantPrivileges(line);
    if (!g) {
      // `GRANT <role> TO <account>` has no ON clause; a role could carry hidden privileges.
      if (/^GRANT\s/i.test(line.trim())) problems.push('the account has a role grant');
      continue; // SET DEFAULT ROLE and similar statements carry no privileges
    }
    if (g.withGrant) problems.push('the account has GRANT OPTION');
    if (g.scope === '*.*') {
      if (!(g.privileges.length === 1 && g.privileges[0] === 'USAGE'))
        problems.push('the account has global privileges');
      continue;
    }
    if (g.scope !== `${policy.database}.*`) {
      problems.push('the account has privileges outside its FLOW schema');
      continue;
    }
    ownSchema = true;
    if (policy.role === 'runtime') {
      for (const p of g.privileges)
        if (!RUNTIME_ALLOWED.has(p) || FORBIDDEN_RUNTIME.includes(p))
          problems.push(`the runtime account holds ${p}`);
    } else if (policy.role === 'backup') {
      for (const p of g.privileges)
        if (!BACKUP_ALLOWED.has(p)) problems.push(`the backup account holds ${p}`);
    }
  }
  if (!ownSchema) problems.push('the account has no privileges on its FLOW schema');
  return [...new Set(problems)];
}

/** Every check that must hold after connecting. Returns problems (empty = verified). */
export function checkConnectionFacts(f: ConnectionFacts, policy: DeploymentPolicy): string[] {
  const problems: string[] = [];
  if (f.database !== policy.database) problems.push(`connected database is not ${policy.database}`);
  const user = (f.currentUser ?? '').split('@')[0];
  const userHost = (f.currentUser ?? '').split('@')[1] ?? '';
  if (user !== policy.expectedUser)
    problems.push('connected account is not the account for this role');
  if (!['localhost', '127.0.0.1', '::1'].includes(userHost))
    problems.push('connected account is not restricted to this computer');
  if (f.timeZone !== '+00:00') problems.push('session time zone is not UTC');
  if (Number(f.foreignKeyChecks) !== 1) problems.push('foreign key checks are disabled');
  if (!f.version || !/mariadb/i.test(f.version)) problems.push('server is not MariaDB');
  if ((f.serverHostname ?? '').toLowerCase() !== policy.serverHostname.toLowerCase())
    problems.push('database server is not on the authorized deployment host');
  problems.push(...checkGrants(f.grants, policy));
  return problems;
}

export const IDENTITY_SQL =
  'SELECT DATABASE() AS db, CURRENT_USER() AS cu, @@session.time_zone AS tz, @@session.foreign_key_checks AS fk, @@hostname AS host, VERSION() AS version';
