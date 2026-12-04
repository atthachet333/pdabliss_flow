#!/usr/bin/env node
/**
 * EP05 FLOW monitor — local evidence and alert file (independent audit AUD-004).
 * Called by scripts/flow-monitor.ps1 after `flow-admin monitor`; works even when the database or
 * the API is down (that is exactly when a local record matters).
 *
 *   node scripts/flow-monitor-report.mjs --dir <state-dir> --exit <code> --out <stdout-file>
 *
 * Writes <dir>/latest.json (sanitized run summary), <dir>/state.json (previous-run facts for the
 * next run, consecutive failures) and appends one line per NEW alert to <dir>/ALERTS.log. A run
 * that could not reach the database is itself an alert: written when the failure starts and then
 * at most once an hour while it lasts (deduplicated), and a "recovered" line when it ends.
 * Prints one JSON line: { level, newAlerts: [...lines], exitCode }.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOUR = 3_600_000;

/** Pure decision (tested): previous state + this run → new state, summary and alert lines. */
export function report({ state, exitCode, stdout, now }) {
  const prev = { consecutiveFailures: 0, failingSince: null, lastFailureAlertAt: null, ...state };
  const at = now.toISOString();
  const line = String(stdout ?? '')
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith('{'))
    .at(-1);
  let run = null;
  try {
    run = line ? JSON.parse(line) : null;
  } catch {
    run = null;
  }
  const ran = (exitCode === 0 || exitCode === 2) && run && run.ok === true;
  const alerts = [];
  if (!ran) {
    const failingSince = prev.failingSince ?? at;
    const due =
      !prev.lastFailureAlertAt || now.getTime() - Date.parse(prev.lastFailureAlertAt) >= HOUR;
    if (due)
      alerts.push(
        `${at} CRITICAL monitor.run: the FLOW monitor could not complete (exit ${exitCode}; database, configuration or release unavailable) since ${failingSince}`,
      );
    return {
      state: {
        lastRunAt: at,
        lastExitCode: exitCode,
        consecutiveFailures: prev.consecutiveFailures + 1,
        failingSince,
        lastFailureAlertAt: due ? at : prev.lastFailureAlertAt,
      },
      latest: { at, level: 'CRITICAL', ran: false, exitCode, detail: 'monitor could not run' },
      alerts,
    };
  }
  if (prev.failingSince)
    alerts.push(`${at} INFO monitor.run: recovered (was failing since ${prev.failingSince})`);
  for (const a of run.alerts ?? [])
    alerts.push(`${at} ${a.level} ${a.check}: ${String(a.detail ?? '').slice(0, 200)}`);
  return {
    state: {
      lastRunAt: at,
      lastExitCode: exitCode,
      consecutiveFailures: 0,
      failingSince: null,
      lastFailureAlertAt: null,
    },
    latest: {
      at,
      level: run.level,
      ran: true,
      exitCode,
      contained: !!run.contained,
      resolved: run.resolved ?? [],
      checks: (run.checks ?? []).map((c) => ({ name: c.name, level: c.level, detail: c.detail })),
      external: run.external ?? null,
    },
    alerts,
  };
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = arg('dir');
  const exitCode = Number(arg('exit'));
  const outFile = arg('out');
  if (!dir || !Number.isInteger(exitCode)) {
    console.error('Usage: flow-monitor-report.mjs --dir <dir> --exit <code> [--out <file>]');
    process.exit(64);
  }
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, 'state.json');
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  const stdout = outFile && existsSync(outFile) ? readFileSync(outFile, 'utf8') : '';
  const r = report({ state, exitCode, stdout, now: new Date() });
  writeFileSync(statePath, `${JSON.stringify(r.state, null, 2)}\n`);
  writeFileSync(join(dir, 'latest.json'), `${JSON.stringify(r.latest, null, 2)}\n`);
  if (r.alerts.length) appendFileSync(join(dir, 'ALERTS.log'), `${r.alerts.join('\n')}\n`);
  console.log(JSON.stringify({ level: r.latest.level, newAlerts: r.alerts, exitCode }));
}
