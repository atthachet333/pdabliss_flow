#!/usr/bin/env node
/**
 * Sanitized PM2 inventory (EP05). Reads `pm2 jlist` and prints JSON with NO environment values:
 * name, status, pid, restarts, uptime, memory, cwd, script, autostart and — for FLOW processes
 * only — the NAMES of any secret-looking environment keys (expected: none) plus selected
 * non-secret FLOW keys (NODE_ENV, FLOW_RELEASE_ID, ports, outbound mode, env-file path).
 *
 *   pm2 jlist | node scripts/flow-pm2-list.mjs
 */
import { readFileSync } from 'node:fs';

// `--dump <path>`: names and statuses saved in a PM2 dump file (no environment values). For FLOW
// entries also the saved outbound mode and the NAMES of any secret-looking keys (expected: none).
const dumpAt = process.argv.indexOf('--dump');
if (dumpAt > 0) {
  let text = readFileSync(process.argv[dumpAt + 1], 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const SECRET_KEY =
    /(SECRET|TOKEN|PASSWORD|PASSWD|DATABASE_URL|_KEY$|^KEY$|CREDENTIAL|ACCESS_KEY)/i;
  const saved = JSON.parse(text).map((p) => {
    const row = { name: p.name, status: p.status ?? null };
    if (/^flow-/.test(p.name ?? '')) {
      const all = { ...(p.env ?? {}), ...p };
      row.mode = all.FLOW_OUTBOUND_MODE ?? null;
      row.label = all.FLOW_PRODUCTION_LABEL ?? null;
      row.secretLikeEnvKeys = Object.keys(all).filter(
        (k) => SECRET_KEY.test(k) && typeof all[k] === 'string',
      );
    }
    return row;
  });
  process.stdout.write(`${JSON.stringify(saved)}\n`);
  process.exit(0);
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', () => {
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1); // PowerShell pipes may add a BOM
  const start = raw.indexOf('[');
  const list = start >= 0 ? JSON.parse(raw.slice(start)) : [];
  const SECRET = /(SECRET|TOKEN|PASSWORD|PASSWD|DATABASE_URL|_KEY$|^KEY$|CREDENTIAL|ACCESS_KEY)/i;
  const FLOW_KEYS = [
    'NODE_ENV',
    'FLOW_RELEASE_ID',
    'FLOW_ENV_FILE',
    'API_PORT',
    'GATEWAY_PORT',
    'FLOW_OUTBOUND_MODE',
  ];
  // Non-secret bounded-canary values (EP05 stage 4): expected on a FLOW worker only.
  const CANARY_KEYS = [
    'FLOW_LIVE_TEST_APPROVED',
    'FLOW_LIVE_TEST_SESSION',
    'FLOW_LIVE_TEST_DESTINATIONS',
    'FLOW_LIVE_TEST_CAP',
    'FLOW_LIVE_TEST_UNTIL',
    // Non-secret production-approval values (EP05 internal beta): FLOW worker only.
    'FLOW_PRODUCTION_APPROVED',
    'FLOW_PRODUCTION_LABEL',
    'FLOW_PRODUCTION_UNTIL',
    'FLOW_PRODUCTION_MONTHLY_BUDGET',
    'FLOW_PRODUCTION_SAFETY_RESERVE',
    'FLOW_PRODUCTION_HOURLY_LIMIT',
    'FLOW_PRODUCTION_DAILY_LIMIT',
  ];
  const CANARY_ENV = new Set(CANARY_KEYS.map((k) => k.toLowerCase()));
  const EXPECTED_ENV = new Set(
    [
      ...['SystemRoot', 'SystemDrive', 'windir', 'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP'],
      ...['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'COMPUTERNAME'],
      ...['USERNAME', 'USERDOMAIN', 'ProgramFiles', 'ProgramData', 'NUMBER_OF_PROCESSORS'],
      ...[
        'PROCESSOR_ARCHITECTURE',
        'OS',
        'ComSpec',
        'FLOW_PM2_TARGET',
        'FLOW_PM2_START_WORKER',
        ...FLOW_KEYS,
      ],
    ].map((k) => k.toLowerCase()),
  );
  const rows = list.map((p) => {
    const e = p.pm2_env ?? {};
    const env = { ...(e.env ?? {}) };
    const flow = /^flow-/.test(p.name);
    const row = {
      name: p.name,
      pmId: p.pm_id,
      status: e.status,
      pid: p.pid || null,
      restarts: e.restart_time ?? 0,
      unstableRestarts: e.unstable_restarts ?? 0,
      uptimeMs: e.status === 'online' && e.pm_uptime ? Date.now() - e.pm_uptime : null,
      memoryMB: Math.round((p.monit?.memory ?? 0) / 1048576),
      cwd: e.pm_cwd ?? null,
      script: e.pm_exec_path ?? null,
      autostart: e.autostart !== false,
      autorestart: e.autorestart !== false,
    };
    if (flow) {
      const all = { ...env, ...e };
      row.secretLikeEnvKeys = Object.keys(all).filter(
        (k) => SECRET.test(k) && typeof all[k] === 'string',
      );
      const worker = /-worker$/.test(p.name);
      row.flowEnv = Object.fromEntries(
        [...FLOW_KEYS, ...(worker ? CANARY_KEYS : [])]
          .filter((k) => env[k] ?? e[k])
          .map((k) => [k, env[k] ?? e[k]]),
      );
      // Names (never values) of app environment keys outside the expected set: the OS allow-list
      // of deploy/ecosystem.config.cjs and scripts/flow-lib.ps1, the FLOW keys and PM2's own.
      // Also added by the launch chain itself (observed, non-secret): PROMPT (cmd.exe default),
      // PWD (PM2: process cwd) and a key named after the process (PM2).
      row.envKeysOutsideAllowList = Object.keys(env).filter(
        (k) =>
          !EXPECTED_ENV.has(k.toLowerCase()) &&
          !(worker && CANARY_ENV.has(k.toLowerCase())) &&
          !/^(pm2_|pm_|unique_id$|prompt$|pwd$)/i.test(k) &&
          k !== p.name,
      );
      row.filterEnv = e.filter_env === true;
    }
    return row;
  });
  process.stdout.write(`${JSON.stringify(rows)}\n`);
});
