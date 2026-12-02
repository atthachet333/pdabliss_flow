/**
 * PDA BLISS FLOW — PM2 process definitions for a deployment target (EP05).
 * Lives inside the immutable release directory; started only by scripts/flow-deploy.ps1:
 *
 *   $env:FLOW_PM2_TARGET='production'; pm2 start deploy\ecosystem.config.cjs --only flow-api,flow-gateway
 *
 * Rules:
 *  - NO secret is ever placed here. PM2 snapshots this env into the shared dump.pm2 on
 *    `pm2 save`; the processes read secrets themselves from FLOW_ENV_FILE (protected file).
 *  - filter_env: true — the caller's shell environment is NOT inherited (it can contain
 *    unrelated tokens); only the explicit allow-list below reaches FLOW processes.
 *  - Names are FLOW-only (flow-*, flow-reh-*). The worker is never auto-started: it is
 *    registered separately after the owner approves a DISABLED startup, with outbound DISABLED.
 *  - Ports come from the deployment file (API_PORT / GATEWAY_PORT only are read here).
 */
const { readFileSync, existsSync } = require('node:fs');
const { basename, join, resolve } = require('node:path');

const target = process.env.FLOW_PM2_TARGET;
if (target !== 'production' && target !== 'rehearsal')
  throw new Error('FLOW_PM2_TARGET must be "production" or "rehearsal".');

const releaseRoot = resolve(__dirname, '..');
const profile = process.env.USERPROFILE;
if (!profile) throw new Error('USERPROFILE is not set.');
const envFile = join(profile, '.pdabliss', 'flow', target, `${target}.env`);
if (!existsSync(envFile)) throw new Error(`Deployment configuration for ${target} is missing.`);
if (!existsSync(join(releaseRoot, 'release-manifest.json')))
  throw new Error('Not an identified release directory (release-manifest.json missing).');

// Read ONLY the two non-secret port keys from the protected file.
const portOf = (key, fallback) => {
  const m = new RegExp(`^\\s*${key}\\s*=\\s*(\\d{2,5})\\s*$`, 'm').exec(
    readFileSync(envFile, 'utf8'),
  );
  return m ? m[1] : fallback;
};
const apiPort = portOf('API_PORT', target === 'production' ? '6768' : '36768');
const gatewayPort = portOf('GATEWAY_PORT', target === 'production' ? '6769' : '36769');
const prefix = target === 'production' ? 'flow' : 'flow-reh';
const logs = 'D:\\S2A_PROJECT\\PDA_BLISS_FLOW\\logs';
const releaseId = basename(releaseRoot);

// Minimal OS environment Node needs on Windows (no user or tool variables).
const os = {};
for (const k of [
  'SystemRoot',
  'SystemDrive',
  'windir',
  'PATH',
  'Path',
  'PATHEXT',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'HOMEDRIVE',
  'HOMEPATH',
  'COMPUTERNAME',
  'USERNAME',
  'USERDOMAIN',
  'ProgramFiles',
  'ProgramData',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'ComSpec',
])
  if (process.env[k]) os[k] = process.env[k];

const common = (name) => ({
  name: `${prefix}-${name}`,
  cwd: releaseRoot,
  exec_mode: 'fork',
  instances: 1,
  interpreter: 'node',
  shutdown_with_message: true,
  kill_timeout: 35000,
  autorestart: true,
  max_restarts: 10,
  min_uptime: '30s',
  restart_delay: 5000,
  watch: false,
  // PM2 7.0.4 ignores a boolean filter_env (Common.js tests filter_env.length). The real protection:
  // scripts/flow-lib.ps1 starts the pm2 CLI with a cleared, allow-listed environment, and verify
  // fails on any secret-like or non-allow-listed key in a FLOW process environment.
  filter_env: true,
  merge_logs: true,
  time: true,
  out_file: join(logs, `${prefix}-${name}-out.log`),
  error_file: join(logs, `${prefix}-${name}-error.log`),
  env: {
    ...os,
    NODE_ENV: 'production',
    FLOW_ENV_FILE: envFile,
    FLOW_RELEASE_ID: releaseId,
    API_PORT: apiPort,
    GATEWAY_PORT: gatewayPort,
  },
});

module.exports = {
  apps: [
    { ...common('api'), script: 'apps/api/dist/server.js' },
    // gateway-main.js, not gateway.js: PM2 loads scripts through its own container, so the
    // direct-run check in gateway.js never fires (process online, nothing bound - EP05 rehearsal).
    { ...common('gateway'), script: 'apps/api/dist/gateway-main.js' },
    {
      ...common('worker'),
      // worker-main.js, not index.js: same PM2 container issue as the gateway (EP05).
      script: 'apps/worker/dist/worker-main.js',
      // PM2 honours autostart:false on EVERY start of the app, so the worker can only run when the
      // guarded flow-deploy.ps1 worker-start step (gates passed) launches PM2 with
      // FLOW_PM2_START_WORKER=DISABLED. A plain `pm2 start` of this file never starts it.
      autostart: process.env.FLOW_PM2_START_WORKER === 'DISABLED',
      env: { ...common('worker').env, FLOW_OUTBOUND_MODE: 'DISABLED' },
    },
  ],
};
