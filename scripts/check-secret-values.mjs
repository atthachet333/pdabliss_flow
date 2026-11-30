#!/usr/bin/env node
/**
 * G08: prove that NO real secret value from the external secret file appears in any
 * tracked/committable file or in the built frontend bundles. Prints counts only.
 * Exits 0 with "SKIPPED" when no secret file exists yet.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// FLOW_ENV_FILE may list several protected files separated by ";" (EP05: production,
// rehearsal, backup and test files are scanned together against a release directory).
const files = (process.env.FLOW_ENV_FILE ?? join(homedir(), '.pdabliss', 'flow', 'dev.env'))
  .split(';')
  .map((f) => f.trim())
  .filter(Boolean)
  .map((f) => resolve(f));
const SECRET_KEYS = [
  'LINE_MESSAGING_CHANNEL_SECRET',
  'LINE_CHANNEL_ACCESS_TOKEN',
  'SESSION_SECRET',
  'LINE_LOGIN_CHANNEL_SECRET',
];
// EP05: the password component of every FLOW connection string is a secret value too.
const URL_KEYS = [
  'DATABASE_URL',
  'DATABASE_MIGRATE_URL',
  'BACKUP_DATABASE_URL',
  'RESTORE_DATABASE_URL',
  'TEST_DATABASE_URL',
  'SHADOW_DATABASE_URL',
];

const present = files.filter((f) => existsSync(f));
if (present.length === 0) {
  console.log('SKIPPED: no external secret file yet (nothing to leak).');
  process.exit(0);
}
const secrets = [];
for (const file of present)
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.+)$/.exec(line.trim());
    if (!m) continue;
    const value = m[2].trim();
    if (SECRET_KEYS.includes(m[1]) && value.length >= 16) secrets.push(value);
    if (URL_KEYS.includes(m[1])) {
      try {
        const pw = decodeURIComponent(new URL(value).password);
        if (pw.length >= 12) secrets.push(pw);
      } catch {
        /* not a URL: nothing to extract */
      }
    }
  }

const targets = [];
let inRepo = false;
try {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  for (const f of out.split(/\r?\n/).filter(Boolean)) targets.push(join(root, f));
  inRepo = targets.length > 0;
} catch {
  /* not a repo */
}
const SKIP = new Set(['node_modules', '.git']);
const walk = (dir) => {
  if (!existsSync(dir)) return;
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p);
    else targets.push(p);
  }
};
if (inRepo) {
  walk(join(root, 'apps', 'web', 'dist'));
  walk(join(root, 'apps', 'web', 'dist-showcase'));
} else {
  walk(root); // a release directory: every file except node_modules (incl. all build output)
}

let leaks = 0;
for (const t of targets) {
  let text;
  try {
    text = readFileSync(t, 'utf8');
  } catch {
    continue;
  }
  for (const s of secrets) if (text.includes(s)) leaks += 1;
}
console.log(`Checked ${secrets.length} secret value(s) against ${targets.length} files.`);
if (leaks > 0) {
  console.error(
    `FAIL: ${leaks} occurrence(s) of a real secret value found. Rotate the affected credential.`,
  );
  process.exit(1);
}
console.log('PASS: no real secret value appears in the repository files or frontend builds.');
