#!/usr/bin/env node
/**
 * Stable digest of build output trees (EP05 release identity).
 *   node scripts/flow-tree-digest.mjs <dir> [<dir> ...]
 * Prints {"<dir>": {"files": n, "sha256": "..."}} where sha256 covers the sorted
 * "relative/path:sha256(content)" lines, so the same artifact always yields the same digest.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

function digest(root) {
  if (!existsSync(root)) return { files: 0, sha256: null, missing: true };
  const files = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(root);
  const lines = files
    .map((f) => relative(root, f).split(sep).join('/'))
    .sort()
    .map(
      (r) =>
        `${r}:${createHash('sha256')
          .update(readFileSync(join(root, r)))
          .digest('hex')}`,
    );
  return {
    files: lines.length,
    sha256: createHash('sha256').update(lines.join('\n')).digest('hex'),
  };
}

const out = {};
for (const d of process.argv.slice(2)) out[d] = digest(resolve(d));
process.stdout.write(`${JSON.stringify(out)}\n`);
