# EP05 — Production target guards and activation policy

EP04 refused every deployment target on purpose. EP05 does not remove those refusals. It adds a separate, explicit deployment path that is the only way any FLOW process can reach `pdabliss_flow`. Development, test and shadow guards are unchanged and now also refuse the rehearsal and restore databases.

## 1. Database target classification

| Database                  | Reachable through                                           | Accounts (fixed by role)                                                    |
| ------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| `pdabliss_flow_dev`       | `db/guard.ts` purposes `dev-runtime`, `dev-migrate`         | `flow_dev_app`, `flow_dev_migrate` (development workstation)                |
| `pdabliss_flow_test`      | `db/guard.ts` purpose `test` (+ `assertDestructiveAllowed`) | `flow_test`                                                                 |
| `pdabliss_flow_shadow`    | `db/guard.ts` purpose `shadow`                              | `flow_shadow`                                                               |
| `pdabliss_flow`           | `deployment/policy.ts`, target `production`                 | `flow_prod_app` (DML), `flow_prod_migrate` (DDL), `flow_prod_backup` (read) |
| `pdabliss_flow_rehearsal` | `deployment/policy.ts`, target `rehearsal`                  | `flow_reh_app`, `flow_reh_migrate`, `flow_reh_backup`                       |
| `pdabliss_flow_restore`   | `scripts/flow-backup.mjs restore-drill` only                | `flow_restore`; refused by every runtime guard                              |

`assertDatabaseTarget` (all dev/test/shadow purposes) and `assertDestructiveAllowed` refuse `pdabliss_flow`, `pdabliss_flow_rehearsal` and `pdabliss_flow_restore` before any other check.

## 2. Deployment target acceptance (`apps/api/src/deployment/policy.ts`)

A deployment connection is accepted only if **all** hold. Nothing falls back.

1. `NODE_ENV=production`. Conversely, `NODE_ENV=production` can only mean a deployment target: it never resolves to `pdabliss_flow_dev` (the EP04 latent risk), and `FLOW_DB_PURPOSE` is refused in production.
2. `FLOW_DEPLOYMENT` is exactly `production` or `rehearsal`. Deployment settings without `NODE_ENV=production` are refused as cross-purpose.
3. `FLOW_DEPLOYMENT_HOST` equals this computer's name (`S2A-SERVER`): a copied configuration refuses to run on any other machine.
4. `FLOW_DB_EXPECTED_HOST` is a loopback literal and `FLOW_DB_EXPECTED_PORT` a valid port; the URL's host and port must equal them.
5. The URL names exactly the target's database and the account reserved for the role (runtime, migrate, backup). A migration or backup credential cannot run the API, and a rehearsal credential cannot touch production.
6. `FLOW_ENV_FILE` must name the protected configuration file explicitly; `dev.env`/`test.env` are refused.
7. After connecting (`PrismaStore.verifyDeploymentIdentity`, and the same checks in `flow-migrate`/`flow-backup`): `DATABASE()`, `CURRENT_USER()` (the role's account at `localhost`/`127.0.0.1`), `@@hostname` = this computer, session time zone `+00:00`, `foreign_key_checks=1`, MariaDB, and `SHOW GRANTS`: no global privilege beyond USAGE, no other schema, no GRANT OPTION, no PROXY or role grants. Runtime may hold only SELECT/INSERT/UPDATE/DELETE; backup only read-type privileges. Grant text is inspected, never printed.
8. API, worker and admin CLI share one start-up path (`deployment/runtime.ts`). A deployment API must bind to loopback.

## 3. Persistent control initialisation

The engine's default control row is `RUNNING` when none exists (EP03 behaviour, kept for development). In production, a missing row would therefore mean "running". EP05 closes this:

- A deployment API or worker **refuses to start** if the `notification_control` row does not exist.
- `flow-admin control-init --confirm` creates it as `EMERGENCY_STOP` (idempotent, audited) and never changes an existing row.
- `flow-admin emergency-stop --confirm` sets `EMERGENCY_STOP` from the server console (version-checked, audited; never resumes).
- Resume remains an Owner Console action with fresh LINE re-authentication (EP04 S3).

## 4. Worker activation policy (`apps/worker/src/config.ts`, `worker-runtime.ts`)

| Mode         | Development (EP04, unchanged)                                             | Deployment target (EP05)                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DISABLED`   | default                                                                   | default; the PM2 definition also pins `FLOW_OUTBOUND_MODE=DISABLED`                                                                                                                                               |
| `DRY_RUN`    | allowed                                                                   | refused on production (it would consume real reminders); allowed on rehearsal                                                                                                                                     |
| `LIVE_TEST`  | `FLOW_LIVE_TEST_APPROVED=owner-approved`, ≤5 destinations, cap ≤20, ≤12 h | `owner-approved:<target>:<session>` (development approval never carries over), ≤2 destinations, cap ≤3 (default 1), window ≤2 h; each destination must exist in the deployment DB, be `ACTIVE` and `PRIVATE_USER` |
| `PRODUCTION` | refused                                                                   | **still refused** — EP05 does not enable unrestricted sending                                                                                                                                                     |

Unchanged EP04 layers still apply to any canary: group push is hard-disabled (`allowGroupPush: false`), dispatch requires a healthy provider clock reference, fresh quota evidence and an unambiguous quota month (≈26 h rollover hold), and the persistent control must be `RUNNING`.

## 5. Guarded migration (`scripts/flow-migrate.mjs`)

`scripts/db.mjs` stays development/test-only. The deployment entry point:

- loads the protected file, resolves the **migrate** role policy, verifies identity and grants after connecting;
- requires an identified release: `release-manifest.json` commit = `--release`, migration files = manifest checksums;
- refuses unmanaged tables (unknown ownership), failed/rolled-back migrations, applied migrations unknown to the release, checksum drift and out-of-order pending migrations;
- requires `--confirm <target>`; requires verified backup evidence (< 12 h, checksum verified) before applying pending migrations to a database that has data, or records the empty-state baseline for a new database;
- runs only `prisma migrate deploy` (no reset, push or drift repair) with a minimal child environment, then re-verifies and writes a sanitized JSON result.

## 6. Verification

| Requirement (§7.4)                                                                              | Evidence                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Correct production target accepted only under policy                                            | `apps/api/tests/deployment-policy.test.ts` — "accepts the authorized production target…"                                                                                             |
| Wrong database / host / port / account rejected                                                 | same file — "rejects wrong database, host, port, account purpose and URL tricks" (16 URLs)                                                                                           |
| Wrong runtime mode / unknown configuration rejected                                             | "refuses missing or wrong runtime mode…", "NODE_ENV=production never falls back…"                                                                                                    |
| Production target rejected by test and destructive tools                                        | "test, shadow, development and destructive tools refuse every deployment database"                                                                                                   |
| Production startup defaults to disabled outbound                                                | `apps/worker/tests/worker.test.ts` — "production starts DISABLED by default…"                                                                                                        |
| Worker refuses unsafe activation                                                                | worker tests (DRY_RUN, approvals, caps, windows) + "accepts only existing ACTIVE private destinations"                                                                               |
| Least privilege enforced at start-up                                                            | "post-connection identity and least privilege" (4 tests)                                                                                                                             |
| Emergency stop persists across restart; group blocked; clock/quota/authorization block dispatch | EP04 suites retained unchanged (`ep03.test.ts`, `consolidated.test.ts`, `clock-health.test.ts`, worker-recovery drills); production start additionally refuses without a control row |
| Real MariaDB identity, grants, migration and control-row refusal                                | deployment rehearsal on the company server (see `EP05-PROGRESS.md`)                                                                                                                  |
