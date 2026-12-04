# Codex independent audit (EP05) — preserved reproduction evidence

- `../../EP05-CODEX-INDEPENDENT-AUDIT.md` — the audit report, committed exactly as received.
- `uncertain-batch.original.test.ts.txt` — the auditor's adversarial file
  (`.qa/ep05-audit/uncertain-batch.test.ts`, Git-ignored), byte-identical
  (SHA-256 `6273a1d79451c077342a599b54d916c4f9f50b7807628dc6f90b269e3d7b03ef`). It asserts the
  UNSAFE behaviour of `af5336d`.
- `remediated-reproductions.test.ts.txt` — the same three scenarios (plus the AUD-003 case) with the
  safe expectations the audit requires; the version that produced the results below.
- `before-after-results.txt` — both files run on an isolated `git worktree` of `af5336d` (own
  `npm ci`) and on the remediation working tree.

To re-run: copy both files to `.qa/ep05-audit/*.test.ts` and `npx tsx --test .qa/ep05-audit/<file>`.
The permanent regressions are `apps/api/tests/support/ep05-remediation.ts` (memory + MariaDB).
