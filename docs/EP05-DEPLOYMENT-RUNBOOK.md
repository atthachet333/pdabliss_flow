# EP05 deployment and rollback preparation

This is a draft for the authorized company-server change window. Required prerequisites are a passing EP04 release verdict, an identified immutable candidate, separate owner approval for EP05 and access to the actual company server. EP04's API and worker database guards deliberately refuse the future production database. The worker also refuses `PRODUCTION` outbound mode. The EP05 implementation must introduce and validate its own production-target allow-list and activation controls before the operational steps below can succeed.

The EP04 candidate uses a conservative rollover hold because the Messaging API monthly consumption response has no reset timestamp. It retains local accepted and uncertain cost separately from approximate aggregate provider usage. Account-specific evidence may support refining the hold later. Keep group dispatch disabled through passive startup and any private canary. Recent privileged access requires unused signed issuance bound to a FLOW session. Include genuine LIFF refresh behavior in the authorized pilot. [EP04 evidence](EP04-EXECUTION.md)

## Ordered preparation

1. On the company server, inventory owned processes, MariaDB, Node/npm, PowerShell, free disk, service identity, timezone and installed PM2/cloudflared versions. Record the exact FLOW-only API/gateway ports and tunnel name. Identify backup storage and credentials owners. Use dedicated loopback bindings and least-privilege service accounts.
2. Check host time with `w32tm /query /status` and `w32tm /query /source`. Under the company's approved Windows Time configuration, sample the approved source with `w32tm /stripchart /computer:<approved-time-host> /samples:8 /dataonly`. Require a synchronized source and repeatable absolute offset within 1 second for this runbook. Investigate large or inconsistent observations before enabling a worker. Preserve worker clock gating as a separate check.
3. Provision the dedicated `pdabliss_flow` schema only in EP05. Record `SELECT DATABASE(), VERSION(), @@session.time_zone, @@session.foreign_key_checks` for the connection. Give the runtime DML only on that schema and use a separate migration account for reviewed DDL. Use credentials scoped to the service identity and enforce access through Windows ACLs. Verify credentials and target for every migration and rollback action.
4. Stage a pinned Git revision and lockfile in a new release directory. Use an approved pinned npm version, `npm ci`, `npm run typecheck`, `npm run build`, both npm audits, secret scans and signed-off EP04 evidence. Verify the gateway serves this exact `apps/web/dist`. Confirm that the isolation/production guard plans are implemented and tested before applying any production migration.
5. Before migration, freeze FLOW writes and keep the worker stopped. Take a transaction-consistent MariaDB backup to owner-restricted storage, capture the SHA-256, record engine versions and verify the recovery procedure against a separate scratch instance. Inspect migration status, apply only committed reviewed SQL via the EP05-specific guarded command, then check migration checksums, schema and representative data. Review locks and allow time for rollback.
6. Put the persistent notification control into `EMERGENCY_STOP` before starting any production runtime. Start API and gateway under the isolated supervisor first. Verify loopback `/api/health`, owner-only operational health and database identity. Start a worker only after approval for a disabled startup smoke. `FLOW_OUTBOUND_MODE=DISABLED` is the required initial value. Check the heartbeat, worker version and Windows IPC shutdown with the actual PM2 instance. Retest without changing unrelated processes.
7. Validate the FLOW-specific named Cloudflare ingress and terminal 404 rule. Origin must be the FLOW loopback gateway. Confirm HTTPS certificate/hostname and unauthenticated liveness without exposing database diagnostics. Confirm LIFF endpoint and signed webhook topology with the owner. Keep contact with the applicable existing console settings and record changes independently. External webhook enablement is a separate approval and must be preceded by signature, replay and destination checks.
8. Review quota, emergency control, worker lock/lease state, clock freshness and safe timing on the actual host. Require an independent reference and current verified quotas. Controlled dispatch needs separate owner approval, a bounded scope and at least one verified canary result with documented provider and holdback evidence. Group dispatch stays disabled until its gate below passes.

## Configuration and supervision draft

Populate configuration outside Git. Keep ephemeral test settings, LINE test credentials and test database URLs out of the production service environment. Verify the API process and gateway have compatible bindings and external origin configuration.

```dotenv
NODE_ENV=production
API_HOST=127.0.0.1
API_PORT=6768
GATEWAY_PORT=6769
PUBLIC_BASE_URL=https://flow.pdabliss.com
CORS_ORIGINS=https://flow.pdabliss.com
FLOW_OUTBOUND_MODE=DISABLED
FLOW_WORKER_POLL_MS=15000
FLOW_WORKER_BATCH=20
# Provision DATABASE_URL, SESSION_SECRET and authorized LINE configuration externally.
```

Example process definitions for a dedicated FLOW supervisor, subject to on-host port and environment review. Set `FLOW_ENV_FILE` and `FLOW_SECRET_DIR` privately in the supervised environment. Register the worker separately after completing the passive startup gate.

```js
const stop = { exec_mode: 'fork', instances: 1, shutdown_with_message: true, kill_timeout: 35000 };
module.exports = {
  apps: [
    { ...stop, name: 'flow-api', script: 'apps/api/dist/server.js' },
    { ...stop, name: 'flow-gateway', script: 'apps/api/dist/gateway-main.js' },
    {
      ...stop,
      name: 'flow-worker',
      script: 'apps/worker/dist/index.js',
      autostart: false,
      env: { FLOW_OUTBOUND_MODE: 'DISABLED' },
    },
  ],
};
```

The `shutdown` IPC path is relevant to Windows. The installed PM2 release and actual service account still need verification. [PM2 graceful shutdown](https://pm2.io/docs/runtime/best-practices/graceful-shutdown/)

## Backups, recovery and rollback

Proposed production policy for owner review is a nightly transaction-consistent encrypted backup, a separate pre-migration backup, 14 daily copies and 8 weekly copies, with one off-host encrypted copy in company-controlled storage. Proposed targets are RPO 24 hours and RTO 2 hours. A scheduled job needs monitoring for missed execution, invalid hash, low space, ownership/ACL drift and failed restore drills. Measure recovery time on the company server before committing to the targets. The EP04 Windows script accepts only guarded development/test sources and a per-process isolated test restore.

1. Roll back for database drift or corruption, unexpected authorization or visibility, failed public routing, repeated worker errors, clock drift, unknown quota, unexpected messages or a failed release canary. Stop new dispatch using `EMERGENCY_STOP`, verify it from the database and stop the FLOW worker gracefully. Preserve the delivery ledger, provider retry keys, control/audit events and timestamps. Already transmitted requests may still be accepted by LINE.
2. Freeze FLOW writes. Capture a new restricted snapshot and hash for investigation. Restore the prior build and configuration as a unit if its schema compatibility with the migrated database is verified. Keep the worker disabled and validate API and gateway health before exposing routes. Roll back only FLOW's ingress mapping if the route changed.
3. For data or schema recovery, use a separately authorized restore into a new isolated database. Verify table inventory, exact counts, migration ledger, foreign keys and representative relationships. Persist emergency stop, quarantine historical rules and suppress unsent rows before pointing any runtime at the restored database. Protect or mark unresolved sends `DELIVERY_UNCERTAIN` and reconcile with the durable provider ledger before restoring eligibility. Repoint only after owner approval and reconciliation of all newer writes affected by the selected recovery point.

## Pilot activation gates

Use a bounded, approved pilot to test a second verified LINE identity, invitations between accounts, intended workspace access and post-offboarding behavior. Obtain independent L08/L09 real-provider acceptance if required before expanding the affected capability, confirm L10 acknowledgement, and observe real signed L13 follow/unfollow after the webhook is authorized. Review LIFF iPhone keyboard and deep-link behavior on physical devices. Inspect all six Sally Flex variants in actual LINE rendering.

Prior to group enablement, the owner selects and approves an isolated group, verifies actual LINE bot join/leave, group membership count, correctly linked workspace, grant revocation, privacy-safe content, one controlled message and suppression after unlink. Require a separate guarded configuration or release change to enable group sending. Before Rich Menu activation, obtain artwork approval and verify the six routes against the real active LIFF session. Keep the existing inactive artwork intact until approval.
