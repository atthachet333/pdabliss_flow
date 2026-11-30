/**
 * One start-up path for the API server, the worker and the admin CLI (EP05). It resolves the
 * runtime target (development/test exactly as in EP04, or an explicit deployment target),
 * connects through the matching guard and verifies the live connection before anything runs.
 */
import { hostname as osHostname } from 'node:os';
import { describeTarget, parseDatabaseUrl } from '../db/guard.js';
import { createPrismaClient, PrismaStore } from '../store/prisma.js';
import {
  assertDeploymentSecretFile,
  DeploymentPolicyError,
  resolveRuntimeTarget,
  type RuntimeTarget,
} from './policy.js';

type Env = Record<string, string | undefined>;

export class RuntimeStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeStartError';
  }
}

export interface OpenedRuntime {
  store: PrismaStore;
  target: RuntimeTarget;
  /** host:port/database — no account, no password. */
  description: string;
}

/**
 * Returns null only for a development start without DATABASE_URL (EP02 behaviour: routes answer
 * 503). A deployment start without a database, secret file or initialised control refuses.
 */
export async function openRuntimeStore(opts: {
  env: Env;
  processEnv: Env;
  secretFile: string | null;
  requireControl: boolean;
  hostname?: string;
}): Promise<OpenedRuntime | null> {
  const target = resolveRuntimeTarget(opts.env, opts.hostname ?? osHostname());
  if (target.kind === 'deployment') {
    assertDeploymentSecretFile(opts.processEnv, opts.secretFile);
    if (!opts.env.DATABASE_URL)
      throw new DeploymentPolicyError('DATABASE_URL is required for a deployment start.');
  } else if (!opts.env.DATABASE_URL) {
    return null;
  }
  const url = opts.env.DATABASE_URL;
  const store = new PrismaStore(
    createPrismaClient(url, target.kind === 'dev' ? target.purpose : target.policy),
  );
  const description = describeTarget(parseDatabaseUrl(url));
  try {
    if (target.kind === 'dev') {
      await store.verifyConnection(target.expectedDatabase);
    } else {
      await store.verifyDeploymentIdentity(target.policy);
      if (opts.requireControl && !(await store.hasControlRow()))
        throw new Error(
          'Connected database has no persistent notification control. Initialise it with "flow-admin control-init --confirm" (EMERGENCY_STOP) first.',
        );
    }
  } catch (e) {
    await store.close().catch(() => undefined);
    const msg =
      e instanceof Error && e.message.startsWith('Connected')
        ? e.message
        : 'connection refused or not ready';
    throw new RuntimeStartError(`database check failed for ${description} (${msg})`);
  }
  return { store, target, description };
}
