# EP05 — Deployment journal (resumable)

Purpose: persistent checkpoint so Claude Code Local, Codex or another session can resume EP05 from the last verified step. Statuses: NOT_STARTED · IN_PROGRESS · PASS · FAIL · BLOCKED · AWAITING_APPROVAL. No secrets, raw LINE IDs or connection strings belong in this file. The machine-readable journal lives outside Git at `D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\deploy-journal.json` (written by `scripts/flow-*.ps1`).

## Resume protocol

1. Read this file and the machine journal.
2. Run `powershell -NoProfile -File scripts\flow-doctor.ps1` (read-only) to re-verify previously completed phases.
3. Continue from the first phase that is not PASS. Never re-provision, re-migrate or re-create resources that the doctor reports as present and owned by FLOW.

## Session 1 — 2026-11-30 22:11–22:30 +07:00 (cloud session, sandboxed)

Could not execute host operations (Linux sandbox, no PowerShell/PM2/MariaDB/network). Only read-only code review was done; its gap analysis is carried into Phase C below. No resources were created.

## Session 2 — 2026-11-30 from 22:25 +07:00 (Claude Code Local, native PowerShell on the company server)

### Execution capabilities (Addendum 2 §2)

| Capability                                  | Observed                                                                 | Status                                    |
| ------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------- |
| Native PowerShell 5.1 + Git Bash            | available, elevated (Administrators)                                     | PASS                                      |
| Repository read/write, `git fetch`          | works; `origin/main` = `397b8a6`                                         | PASS                                      |
| Node / npm / PM2 / cloudflared              | node v24.19.0, npm 11.17.0, PM2 7.0.4, cloudflared (service)             | PASS                                      |
| MariaDB client tools                        | `C:\Program Files\MariaDB 12.3\bin` (mariadb, mariadb-dump, mariabackup) | PASS (not on PATH; scripts use full path) |
| MariaDB administrative login                | no credential available to the agent; interactive masked prompt required | AWAITING OWNER (one local command)        |
| Cloudflare ingress change                   | tunnels are remotely managed (token mode); no local cert/API token       | AWAITING OWNER (dashboard, one hostname)  |
| Outbound HTTPS (GitHub, npm, LINE API, NTP) | works                                                                    | PASS                                      |

### Phase 0 — Baseline — PASS

| Check         | Observed                                                                                                                  | Status |
| ------------- | ------------------------------------------------------------------------------------------------------------------------- | ------ |
| Host identity | `S2A-SERVER`, Windows 11 Pro 10.0.26100, i7-10700, 63.7 GB RAM, uptime ~15 days                                           | PASS   |
| Checkout      | `D:\S2A_PROJECT\pdabliss_flow`, `main`, HEAD = `origin/main` = `397b8a6a3097defb0ffb7702d0cc8391493bcbdf` (fetched 22:27) | PASS   |
| Working tree  | clean except this journal                                                                                                 | PASS   |
| Disk          | C: 100 GB free · D: 878 GB free · G: 1.7 TB free                                                                          | PASS   |

### Phase A — Server preflight (sanitized) — PASS with recorded pre-existing findings

- **PM2 (shared, 23 apps):** 22 online, `pos-app` stopped (pre-existing). `pdabliss-property-backend` shows 74 restarts (pre-existing, not FLOW). No `flow-*` names exist. PM2 home `C:\Users\This PC\.pm2`. ~~daemon runs as the interactive user `This PC`~~ **Corrected in session 3: the shared daemon (pid 2228) runs as NT AUTHORITY\SYSTEM** (started by the SYSTEM boot task); see [EP05-PM2-DAEMON.md](EP05-PM2-DAEMON.md). Resurrection: HKCU Run `pm2-windows-startup` + task `PM2 Auto Resurrect Boot` (Ready) + `C:\Scripts\pm2-autostart.vbs`; all resurrect from `dump.pm2`.
- **Ports:** 6767, 6768 and 6769 are free. FLOW keeps API 6768 and gateway 6769 on 127.0.0.1. 6767 (Vite dev) is not used in production.
- **MariaDB:** service `MariaDB` 12.3.3 (Running, Automatic, `NT SERVICE\MariaDB`), port 3306, InnoDB buffer pool 6 GB. **Pre-existing finding:** listens on `0.0.0.0:3306` with an enabled inbound Allow rule "MariaDB 3306" (profile Any), and the Private/Public firewall profiles are disabled. Not changed (shared infrastructure). FLOW mitigation: FLOW accounts exist only for `localhost` and `127.0.0.1`.
- **PostgreSQL 18:** running, not used by FLOW.
- **Cloudflare:** two remotely managed tunnels (`Cloudflared` → metrics 127.0.0.1:20241, ingress version 41, carries all `*.pdabliss.com` apps; `CloudflaredS2A` → 20242). `flow.pdabliss.com` has **no DNS record and no ingress rule** (free). The company convention (PDA SURPRISE / SOLUTION runbooks) is that the owner adds the public hostname on the existing tunnel in the dashboard.
- **Scheduled tasks:** PDA ONE Production Backup runs daily at 00:30 as SYSTEM. FLOW backup will avoid that slot.
- **Release convention:** `D:\S2A_PROJECT\<APP>\releases\<yyyyMMdd-HHmmss>-<name>-<sha7>`, `shared\`, `CURRENT_RELEASE.txt`, `deploys.log` (PDA_BLISS_SOLUTION). FLOW adopts `D:\S2A_PROJECT\PDA_BLISS_FLOW\`.

### Phase B — Time synchronisation — PASS (offset) / AWAITING_APPROVAL (continuous discipline)

- Timezone `SE Asia Standard Time` (UTC+07:00) — PASS.
- Offset (`w32tm /stripchart /dataonly`): time.windows.com +0.0149…+0.0156 s (6 samples), th.pool.ntp.org +0.0152…+0.0159 s (6), time.google.com +0.0149…+0.0299 s (4). HTTPS `Date` headers (1 s resolution) from api.line.me, cloudflare.com and google.com are consistent. Repeatable |offset| < 0.03 s — **PASS** (requirement < 1 s).
- Source: `time.windows.com,0x9` (NTP). Event 35 at 22:08 today: synchronising, stratum 5.
- **Finding:** `W32Time` is _Manual (trigger start)_ and currently Stopped; the host is disciplined intermittently (domain-join/custom trigger + task), not continuously. Accurate today, but drift between triggers is not bounded by an always-on service. **Recommendation (needs owner approval, system-wide):** `sc config w32time start= auto` + `net start w32time` (no server/NTP-source change). Required before _worker activation_; not required for passive deployment. The application-side `DispatchClock` (provider `Date` reference) remains the second layer and is not weakened.

- **Owner approval received (2026-11-30, via the Claude Code approval dialog):** W32Time automatic start. Executed 22:51: `sc config w32time start= auto` -> SUCCESS; `net start w32time` -> started. Now `StartMode=Auto, State=Running`. Peer `time.windows.com,0x9` is _Pending_, first poll in ~3.8 h (SpecialPollInterval 16384 s, the Windows default cadence). No `/resync` was forced (not part of the approval). Offset re-measured at 22:53: +0.033 s (3 samples). **Phase B = PASS** for passive deployment; the worker-activation gate re-checks `w32tm /query /status` = synchronised.

### Phase C — Production target guards and activation policy — IMPLEMENTED, unit-verified (real-MariaDB verification pending E)

Design and evidence: [EP05-PRODUCTION-GUARDS.md](EP05-PRODUCTION-GUARDS.md). Summary:

- `apps/api/src/deployment/policy.ts` (new): explicit, host-bound deployment targets `production` / `rehearsal`, role-fixed accounts, post-connection identity + `SHOW GRANTS` least-privilege verification. `NODE_ENV=production` never resolves to the development database any more (EP04 latent risk closed).
- `apps/api/src/deployment/runtime.ts` (new): single start-up path for API, worker and admin CLI. A deployment start refuses without `FLOW_ENV_FILE`, without `DATABASE_URL`, and **without an existing persistent control row** (the engine default would be RUNNING).
- `db/guard.ts`: dev/test/shadow/destructive guards also refuse `pdabliss_flow_rehearsal` and `pdabliss_flow_restore`.
- Worker: PRODUCTION still refused; DRY_RUN refused on production; deployment canary approval is `owner-approved:<target>:<session>` (no carry-over from development), ≤2 private ACTIVE destinations verified in the deployment DB, cap ≤3 (default 1), window ≤2 h.
- `flow-admin`: `control-status`, `control-init --confirm` (EMERGENCY_STOP, idempotent, audited), `emergency-stop --confirm`, `deployment-state` (sanitized counts); `import-ep01-owner` refused on deployment databases; `promote-owner` needs `--deployment-recovery`.
- `scripts/flow-migrate.mjs` (new): guarded production migration entry point (release-bound, drift/partial-failure refusal, backup evidence, `migrate deploy` only).
- Gates after implementation (22:58): typecheck PASS; **376 unit tests, 0 failures** (api 197 incl. 16 new, worker 8 incl. 3 new); ESLint 0 problems; Prettier clean.

### Deployment automation (Addendum 2 §3, §7) — written and syntax-verified

`scripts/flow-doctor.ps1` (read-only doctor + non-interference snapshot/compare), `flow-db-provision.ps1` (owner-run, masked), `flow-release.ps1` (immutable release from a commit, pinned npm@11.21.3), `flow-deploy.ps1` (identity, migrate, control-init, start, verify, promote, persist, stop), `flow-backup.mjs` (guarded encrypted backup/verify/restore-drill/retention), `flow-backup-task.ps1` (FLOW-only SYSTEM task 03:15), `flow-rollback.ps1` (contain/release/unexpose), `flow-set-secret.ps1` (masked LINE secrets), `deploy/ecosystem.config.cjs` (no secrets; `filter_env: true`).

**Finding fixed before first use:** PM2 copies the caller's environment into every app and into the shared `dump.pm2`. This shell carries `CLAUDE_CODE_MESSAGING_TOKEN` and other session variables. The FLOW ecosystem therefore uses `filter_env: true` plus an explicit OS allow-list, and `verify` / the doctor fail if any secret-like key appears in a FLOW process environment.

Non-interference baseline captured 22:49:51 (`shared\evidence\20261130-224951-baseline-pre-ep05.json`): 23 PM2 apps (22 online, `pos-app` stopped; `pdabliss-property-backend` 74 restarts pre-existing), 4 services, 21 public hostnames (pre-existing non-2xx: `api-*` 404 at `/`, `pos-systems2a` 502, `pdabliss.s2aconsultant.com` no response, `www.pdabliss.com` 307). `dump.pm2` lists the same 23 apps, so a later `pm2 save` that only adds FLOW api/gateway is safe.

### Owner actions — status verified on the server (not just reported)

| Action                              | Owner answer (dialog)    | Server evidence (23:00)                                                                                                                                                                      | Status              |
| ----------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Run `scripts\flow-db-provision.ps1` | "Done" (twice)           | no `%USERPROFILE%\.pdabliss\flow` in any profile; hardened script writes `PDA_BLISS_FLOW\logs\provision-*.log` as its first action and no log exists -> the script has not run on S2A-SERVER | **BLOCKED (owner)** |
| Cloudflare public hostname          | "Added" / "Saved it now" | tunnel :20241 config still version 41, :20242 version 12, no `flow.pdabliss.com` rule; DNS NXDOMAIN                                                                                          | **BLOCKED (owner)** |
| W32Time automatic start             | Approved                 | executed and verified (above)                                                                                                                                                                | PASS                |

## Phase table

| Phase                                 | Status                                                            | Next executable action                                                                                              |
| ------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 0 Baseline                            | PASS                                                              | —                                                                                                                   |
| A Server preflight + non-interference | PASS                                                              | baseline saved; compare after each phase (`flow-doctor.ps1 -CompareTo <baseline>`)                                  |
| B Time sync                           | PASS                                                              | worker gate re-checks synchronised status                                                                           |
| C Production guards                   | PASS (unit) / real DB pending                                     | rehearsal on `pdabliss_flow_rehearsal` after E                                                                      |
| D Candidate                           | IN_PROGRESS                                                       | session 3 candidate staged (see below); full gate incl. `npm run test:db` after E; push                             |
| E–F DB provision + migrate            | PARTIAL → AWAITING owner re-run (corrected, resumable script)     | owner re-runs `flow-db-provision.ps1` once; agent verifies with `-VerifyOnly`; then rehearsal -> production migrate |
| G PM2 passive                         | NOT_STARTED (unblocked by PM2 guard; waits for E–F)               | elevated shell: `flow-deploy.ps1 -Target production -Step identity,migrate,control-init,start,verify`               |
| H Cloudflare                          | ROUTE VERIFIED (owner-created 2026-12-01); HTTPS health pending G | after G: public `https://flow.pdabliss.com/api/health` = 200                                                        |
| I–K Security / backup / monitoring    | NOT_STARTED                                                       | after G                                                                                                             |
| L Passive acceptance                  | NOT_STARTED                                                       |                                                                                                                     |
| M Disabled worker                     | NOT_STARTED                                                       | AWAITING_APPROVAL once L passes                                                                                     |
| N–O LINE activation / pilot           | NOT_STARTED                                                       | each step separately gated                                                                                          |

Resources created by EP05 so far (all FLOW-owned): `D:\S2A_PROJECT\PDA_BLISS_FLOW\{shared\evidence,logs}`; W32Time start type changed to Automatic (owner-approved, system-wide). No database, account, PM2 process, tunnel route or scheduled task has been created.
Real LINE messages sent in EP05: **0**.

### Session 2 continued (23:00-23:05) — candidate staging and negative start-up evidence

- Release automation fixes found by running it (both committed): Windows PowerShell 5.1 turned npm's stderr deprecation notice into a terminating error under `Stop` + `2>&1` (fixed in release/deploy/rollback/lib: native calls judged by exit code), and the non-Git secret walk scanned the gitignored generated Prisma client (now mirrors `.gitignore`). Failed partial release directories (no manifest) were removed; they were never used.
- **Rehearsal candidate staged:** `D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261130-230220-flow-577bc98` from local commit `577bc983cee3095d704cf6da2ab5bf5ca6e236f7` (not yet pushed). Pinned npm 11.21.3, node v24.19.0, lockfile `db76d50bd543d29e…`, artifacts: web 53 files `96e2645ed31d…`, api 234 `f63aa9d30d51…`, worker 6 `cf0ee703577b…`, shared 57 `d1680f4332a5…`; 4 migrations with checksums; build 49 s; showcase excluded; file-pattern secret scan PASS (317 files); configured-value scan SKIPPED (no protected files yet). Re-run reused the verified release (idempotent); `flow-deploy -Step identity` PASS.
- **Negative start-up tests on the built release (no port bound, no listener left):**

| Misconfiguration                                  | Result                                                                                 |
| ------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `NODE_ENV=production` without `FLOW_DEPLOYMENT`   | refused: FLOW_DEPLOYMENT must be production or rehearsal (no dev fallback)             |
| configuration bound to another host               | refused: FLOW_DEPLOYMENT_HOST does not match this computer                             |
| development database URL                          | refused: unexpected database for the production runtime role                           |
| migration credential used as runtime              | refused: must use the account reserved for that role                                   |
| non-loopback database host                        | refused: FLOW_DB_EXPECTED_HOST must be loopback                                        |
| correct shape, credential not accepted            | refused: database check failed for 127.0.0.1:3306/pdabliss_flow (no secret in message) |
| deployment settings without `NODE_ENV=production` | refused: cross-purpose start                                                           |
| worker `FLOW_OUTBOUND_MODE=PRODUCTION`            | refused (exit 2): unrestricted PRODUCTION sending is not enabled                       |
| worker `DRY_RUN` on production                    | refused (exit 2): would consume real reminders                                         |

## Session 3 — 2026-12-01 from 18:40 +07:00 (Claude Code Local, elevated native PowerShell on S2A-SERVER)

### Native execution capability gate — PASS (12/12)

Host `S2A-SERVER` (Windows 11 Pro 10.0.26100), PowerShell 5.1 elevated, repo `D:\S2A_PROJECT\pdabliss_flow` (origin `atthachet333/pdabliss_flow`, `origin/main` = `397b8a6` reachable, local `main` 4 EP05 commits ahead), node v24.19.0 / npm 11.17.0, registry ping OK, PM2 7.0.4 inventory via the exact `pm2.cmd` + `PM2_HOME` (23 apps: 22 online, `pos-app` stopped), MariaDB 12.3.3 service + client by full path, cloudflared 2026.8.2 (both services running), W32Time running (offset ~0.05 s), repo write probe, this journal clean. Not a sandbox.

### Review of the four local EP05 commits — still valid

`79a25b3` (guards, policy, automation), `cda91ff` (PS 5.1 native stderr), `577bc98` (secret walk), `e3dbf12` (journal). Re-verified on HEAD at 18:55: Prettier clean, ESLint 0, typecheck PASS, **376 unit tests, 0 failures** (93 + 14 + 197 + 8 + 61 + 3). Staged candidate `20261130-230220-flow-577bc98` still matches its manifest (doctor `release.identity` PASS). Evidence of sessions 1–2 (negative start-up tests, time sync, baseline) remains valid; nothing was repeated.

### Shared PM2 daemon anomaly — investigated (read-only), FLOW guard implemented

Full record: [EP05-PM2-DAEMON.md](EP05-PM2-DAEMON.md). Summary:

- **2228** = the only shared daemon: NT AUTHORITY\SYSTEM, boot task, serves both global pipes (kernel-verified), supervises all 22 online apps. **All PM2 apps, and FLOW once started, run as SYSTEM.**
- **32820** = inert orphan: `This PC`, limited token, created 2026-11-22 23:11 by a non-elevated `pm2` call that could not open the SYSTEM-owned pipes (write = SYSTEM/Administrators only); it overwrote `pm2.pid`, never bound, has no children, no endpoints, no CPU.
- PM2 on Windows uses machine-global pipes regardless of `PM2_HOME`; `pm2.pid` is not used for routing.
- **Decision:** FLOW can be supervised without resolving the orphan, under an enforced guard (`scripts/flow-lib.ps1`): pinned `pm2.cmd` + `PM2_HOME`, elevated caller required, both pipes served by one identified `Daemon.js`, no other daemon supervising anything, and the serving daemon re-verified unchanged after every PM2 call. Otherwise no pm2 command is run. Verified under a limited token: verdict BLOCKED, no daemon spawned, `pm2.pid` unchanged.
- `flow-deploy.ps1` / `flow-rollback.ps1` use only `Get-FlowPm2` / `Invoke-FlowPm2Mutation`; `persist` uses the pinned `dump.pm2`; rollback `contain` keeps the database EMERGENCY_STOP even when PM2 is not addressable; `unexpose` checks FLOW release ownership before stopping.
- Doctor: new `pm2.daemon` (PASS), `pm2.orphans` (INFO), `pm2.pidfile` (INFO); `runtime.pm2` no longer calls the CLI; `db.identity` is BLOCKED (not FAIL) while the configuration file is missing.
- **Owner approval request (optional, not needed for FLOW):** terminate orphan 32820 and restore `pm2.pid` = 2228 — exact steps, impact, verification and rollback in EP05-PM2-DAEMON.md §3. Not executed.

### Read-only checks (19:00–19:01)

- Doctor (production): 15 PASS; BLOCKED only `config.file`, `db.identity`, `backup.latest`, `backup.schedule` (all wait for the owner's provisioning); AWAITING `routing.ingress`, `routing.dns`. Evidence `shared\evidence\20261201-190050-doctor-production.json`.
- Time: W32Time Auto/Running, source time.windows.com, max |offset| 0.053 s (3 samples) — PASS for passive deployment; the worker-activation gate re-measures.
- Non-interference vs `20261130-224951-baseline-pre-ep05.json`: only `pdabliss-property-backend` restarts 74 → 76 (pre-existing, not FLOW, untouched). Evidence `shared\evidence\20261201-190122-noninterference.json`.
- Owner actions re-checked on the server: `%USERPROFILE%\.pdabliss\flow` still absent, no `provision-*.log`; tunnels :20241 v41 / :20242 v12 have no `flow.pdabliss.com` rule; DNS NXDOMAIN → both still **BLOCKED (owner)**.

### Release candidate (19:04–19:06) — staged, identity PASS, reproducible

- Local commit `e2e91102e0958db1b587669fd92bb1978469c543` (PM2 guard + docs; not pushed — push stays after `npm run test:db`, which needs E).
- `D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261201-190401-flow-e2e9110`: pinned npm 11.21.3, node v24.19.0, lockfile `db76d50bd543d29e…`, build 66 s, showcase excluded, file-pattern secret scan PASS (318 files), configured-value scan SKIPPED (no protected files yet), manifest read-only. `flow-deploy -Target rehearsal -Step identity` PASS.
- **Reproducibility:** web `96e2645ed31d…` (53), api `f63aa9d30d51…` (234), worker `cf0ee703577b…` (6), shared `d1680f4332a5…` (57), lockfile and the 4 migration checksums are **byte-identical** to `20261130-230220-flow-577bc98`. The negative start-up evidence of session 2 therefore applies unchanged to this candidate. This is the candidate for rehearsal; production promotion still needs `test:db`, rehearsal and push.

### Owner actions (consolidated)

| #   | Action                                                                                                                                                                                                                                                                                | Needed for                   | Status                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------ |
| 1   | As **This PC**, in a PowerShell window: `powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-db-provision.ps1` and enter the MariaDB administrator login at the masked prompt. It writes `PDA_BLISS_FLOW\logs\provision-*.log` (verifiable) | E–F, `test:db`, rehearsal, G | DONE (owner 21:06) and verified by agent         |
| 2   | Cloudflare dashboard: public hostname `flow.pdabliss.com` → `http://127.0.0.1:6769` on the tunnel that serves `*.pdabliss.com` (metrics :20241). Only after G passes locally                                                                                                          | H                            | DONE (owner 2026-12-01), route verified by agent |
| 3   | Optional: approve removal of orphan PM2 daemon 32820 + `pm2.pid` = 2228 (EP05-PM2-DAEMON.md §3)                                                                                                                                                                                       | not FLOW                     | AWAITING                                         |

### Next executable actions (agent, after owner action 1)

1. Doctor + `npm run test:db` (MariaDB suite on `pdabliss_flow_test`) → push `main` → production-eligible candidate (`flow-release.ps1` without `-AllowUnpushed`; reused if digests match).
2. Rehearsal on `pdabliss_flow_rehearsal`: `flow-deploy.ps1 -Target rehearsal -Step identity,migrate,control-init,start,verify,stop` from an **elevated** shell (the PM2 guard refuses otherwise), backup + restore drill, non-interference compare.
3. Production G (passive, worker never started), then H after owner action 2.

Real LINE messages sent in EP05: **0**. Webhook, LINE Login publication, Rich Menu, group delivery, worker: all untouched.

## Session 3 (continued) — 2026-12-01 19:11–19:35 +07:00 — partial database provisioning and recovery

### What happened (owner run at 19:11, log `PDA_BLISS_FLOW\logs\provision-20261201-191131.log`)

Administrator login succeeded; the 5 databases were created and all 9 FLOW accounts were created with new random passwords and schema-level grants; then the script failed with `An object at the specified path C:\Users\THISPC~1 does not exist.` before writing any protected file.

### Root cause (reproduced)

- `%TEMP%` on this host is the 8.3 short path `C:\Users\THISPC~1\AppData\Local\Temp` (user name contains a space; 8.3 names enabled on C:). Profile = `C:\Users\This PC` (registry ProfileList for the user SID = `[Environment]::GetFolderPath('UserProfile')` = `%USERPROFILE%`).
- The admin option file was created in `%TEMP%`. In the `finally` block, `Remove-Item -LiteralPath <short path>` throws a **terminating** `FileSystemProviderStrings.ItemDoesNotExist` in Windows PowerShell 5.1 **when the current location is on drive C:** (the default for a normal window: `C:\Users\This PC`); `-ErrorAction SilentlyContinue` does not suppress terminating errors; the `trap` exited. Reproduced with a dummy file: fails from `C:\Users\This PC` and `C:\Windows\System32`, works from `D:\` (which is why session 2's tests passed).
- Design flaw behind the damage: the generated passwords were persisted only **after** the account changes. Result: **all 9 credentials lost** (accounts exist with passwords nobody holds), no protected file written, and the admin option file left on disk.

### Recovery actions (agent, 19:15–19:35)

- **Leftover admin option file** `C:\Users\This PC\AppData\Local\Temp\flow-prov-c8da….cnf` (ACL: `This PC` only) was overwritten with zeros and deleted without being read. It existed 19:11:39–~19:15. Rotating the MariaDB administrator password is at the owner's discretion (exposure limited to the owner's own account).
- **Database state** (MariaDB datadir, read-only): `pdabliss_flow`, `_rehearsal`, `_restore`, `_test`, `_shadow` all exist since 19:11:40, empty (only `db.opt`), utf8mb4 / utf8mb4_unicode_ci. No other `*flow*` schema. Nothing to drop or reset.
- **`scripts/flow-db-provision.ps1` rewritten** (commit `2c8cae9`): long profile path from Windows, never `%TEMP%`; protected folders/files created with SID-based ACLs from the first byte (you + SYSTEM; `test.env` and temporary option files you only), atomic writes, ACL verification; every stored credential tested by logging in as the account; working credentials kept, missing/non-authenticating ones recovered; **each new credential written to its protected file before it is applied**, then verified by login + `SHOW GRANTS` privilege sets (same reading as `policy.ts`); temporary secrets overwritten + deleted with .NET on every exit path; new `-VerifyOnly` (no admin) and `-SelfTest` modes. `flow-release.ps1` tar cleanup fixed for the same PS 5.1 bug.
- **Self-test** (scratch folder, started from `C:\Users\This PC`): 11/11 PASS elevated and 11/11 PASS under a limited (non-elevated) token — profile resolution, folder/file ACLs (exactly `This PC` + SYSTEM, not inherited), atomic replace, user-only option file, option-file removal with the current location on C:, no leftovers, and MariaDB authentication-failure handling with a path containing a space.
- **`-VerifyOnly` on the real location** (no admin): protected folders created (`.pdabliss`, `.pdabliss\flow`: `This PC` + SYSTEM; `.provision`: `This PC` only); all 9 accounts `MISSING`, 6 files missing → recovery needed, as expected.

### Why the administrator credential is needed once more

Only an administrator can set the password of an existing MariaDB account; no FLOW account holds `CREATE USER`. The 9 FLOW accounts are recovered by the corrected script (password written to the protected file first, then applied, then verified by logging in). No other account or database is touched; databases are not recreated.

### Cloudflare (owner-created, verified by the agent)

- Tunnel `Cloudflared` (metrics :20241, the `*.pdabliss.com` tunnel) config version 41 → **42**: exactly one new rule `flow.pdabliss.com -> http://127.0.0.1:6769` (no path, default origin settings). Tunnel :20242 unchanged (v12). No rule for the rehearsal ports 36768/36769.
- Public DNS (1.1.1.1): proxied A/AAAA records. The server's own resolver still caches the earlier NXDOMAIN (not flushed: system cache).
- Via the Cloudflare edge: `https://flow.pdabliss.com/` and `/api/health` → **502 from Cloudflare** (origin closed). Ports 6768/6769 free → nothing else can be exposed through the route. Not deployed yet.

### Next checkpoint

1. Owner: one run of the corrected script (see owner actions below).
2. Agent: `flow-db-provision.ps1 -VerifyOnly` (all 9 OK), doctor, `npm run test:db`, push, production-eligible candidate, rehearsal (elevated, PM2 guard), backup + restore drill, production G, H health, non-interference.

## Session 3 (continued) — 2026-12-01 19:43–20:25 +07:00 — second provisioning failure, root cause and full-path verification

### What happened (owner run 19:43 from `C:\WINDOWS\system32`, log `provision-20261201-194339.log`)

Profile, folders, file writes and administrator login succeeded; 5 databases verified (0 tables, no ledger); `flow_prod_app` password persisted → applied → verified OK; `flow_prod_migrate` credential persisted; the next administrator statement failed: `Could not open required defaults file: …\.provision\opt-***.cnf`.

### Root cause (reproduced, not inferred)

`Test-Account` ended with `finally { Clear-TempSecrets }`, which removed **every** tracked temporary file — including the administrator session's defaults file. The first account verification inside the admin session therefore deleted the admin file. Reproduced with the real function definitions (loaded from the script's AST), real files and the real `mariadb.exe`, from `C:\Windows\System32`: session file exists → session query OK → `Test-Account` OK → session file gone → next session query fails with the identical message. Not a path, quoting, encoding, ACL or argument problem.

The new tests also found two defects of the same rewrite **before** any owner run: (1) PowerShell variable names are case-insensitive — a local `$p` in the core loop overwrote the provider `$P`; because the protected files now exist, the next owner run would have failed at the admin step; (2) in the real `SetAccount`, `$a = $A.acct` overwrote `$A`, so the SQL would have carried an **empty password**.

### State after the failure (verified without administrator, by logging in as each account)

`flow_prod_app` **OK** (authenticates, exact grants) — preserved. `flow_prod_migrate` **DENIED** (credential persisted first by design, not applied) — to recover. 7 accounts **MISSING**. 6 protected files present with exact ACLs (`This PC` + SYSTEM; `test.env` `This PC` only). No leftover secret files (`.provision` empty, no `flow-prov-*` in `%TEMP%`, no `.tmp-*`); 10 provisioning logs scanned: 0 secret-like strings. Datadir: still exactly the 5 FLOW schemas.

### Correction (commit `169987c`)

- `scripts/flow-provision-lib.ps1` (new): every temporary secret file has exactly one owner and is removed only by it; the admin defaults file belongs to the admin session and is validated before **every** use (exists, same creation stamp, user-only ACL, readable); run lock (released by Windows even when the window is killed); stale files of killed runs removed at start; orchestration behind a provider seam (real `mariadb.exe` / test double); account SQL from a pure builder that refuses anything but a generated 48-hex password; only the server's `ERROR` line is surfaced (`mariadb.exe` echoes failed statements, which may contain a password); administrator login requested **only if** an account actually needs recovery; path-length guard (PS 5.1, production longest path 120 chars).
- `scripts/flow-db-provision.ps1`: thin entry; `-CredentialFromStdin` (redirected stdin only) for automated tests.
- `scripts/flow-db-provision-test.ps1` (new): STATIC / REAL / SIM.

### Test evidence (final code)

| Kind                                                    | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Result                 |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| STATIC                                                  | AST: no function assigns to a (case-insensitive) parameter name — proven to flag both re-introduced defects; SQL builder refuses empty/short passwords; grant-set parsing                                                                                                                                                                                                                                                                                             | 3/3                    |
| REAL (actual `mariadb.exe`, read-only, `flow_prod_app`) | login via defaults file in a path with spaces; DENIED/MISSING classification; **session file survives 10 rounds of session query + 2 child logins**; ServerInfo/DbState through the session; failed statement surfaces ERROR line only; removed session file refused before the client runs; 20 consecutive logins; cleanup on exception; killed child process leaves a file → next start removes it; concurrent run refused by lock                                  | 15/15                  |
| SIM (real orchestration, files, ACLs; MariaDB double)   | fresh provisioning; replica of the current state → exactly 8 recovered, `flow_prod_app` untouched; all-OK → no admin prompt; **72 failure-injection cases** (9 accounts × before apply / after apply / post-set verify / final verify × cleaned-up / killed) → resume to 9 OK, working credentials kept, no leftovers; failures at ServerInfo/DbState/CreateDb/FinalChecks; wrong admin password; foreign tables stop; grant drift repaired; tampered ACLs restricted | 15/15                  |
| Matrix                                                  | elevated from `C:\Windows\System32`, `C:\Users\This PC`, `D:\…\pdabliss_flow`; **non-elevated** from System32 and profile                                                                                                                                                                                                                                                                                                                                             | 33/33 in each of the 5 |
| Entry script end-to-end                                 | real `flow-db-provision.ps1` from System32 with `flow_prod_app` as stand-in administrator (stdin): admin session opened, ServerInfo + DbState through it, `CREATE DATABASE` denied (ERROR 1044, no change possible), trap → no files, lock released; `-VerifyOnly` from System32                                                                                                                                                                                      | as expected            |

**Not executable without the administrator (documented limitation):** `CREATE/ALTER USER`, `REVOKE`/`GRANT`, `FLUSH PRIVILEGES` and `mysql.user` queries in the new orchestration. Real-server evidence for exactly these statements exists from the owner runs (19:11: all 9 accounts set + privilege checks; 19:43: `flow_prod_app` set and verified with exact grants); their sequencing is covered by SIM. The interactive `Read-Host -AsSecureString` prompt is the unchanged code that authenticated at 19:43; the stdin branch tested here calls the same `ProviderReal_OpenAdmin`.

### Next checkpoint

One owner run of `flow-db-provision.ps1` (8 accounts to recover; admin login requested once). Then agent: `-VerifyOnly` (9 OK), doctor, `npm run test:db`, push, production-eligible candidate, rehearsal, backup + restore drill, production G, H health, non-interference.

## Session 3 (continued) — 2026-12-01 21:07–21:30 +07:00 — provisioning verified; production guard finding

- **Owner run 21:06:56 (`provision-20261201-210656.log`): DONE.** Exactly the 8 accounts recovered, `flow_prod_app` kept, 18 account entries (localhost + 127.0.0.1 only), admin session closed.
- **Independent verification** (`flow-db-provision.ps1 -VerifyOnly` from `C:\Windows\System32`): all 9 accounts authenticate with exactly their own grants; all 6 file ACLs as intended; no lock, scratch, `.tmp-` or legacy `%TEMP%` files.
- **MariaDB integration suite:** `db.mjs deploy test` applied the 4 committed migrations to `pdabliss_flow_test`; `npm run test:db` **86/86 PASS** (66 s).
- **Push:** `origin/main` `397b8a6..c2e062a` (10 commits, fast-forward). No TS/JS changed since the last full gate (`e3dbf12`: 376 unit tests), so that evidence stands.
- **Production-eligible candidate** `D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\20261201-211846-flow-c2e062a` from the pushed commit (no `-AllowUnpushed`): pinned npm 11.21.3, file-pattern secret scan PASS (320 files), **configured-value scan PASS** (now against all protected files), identity PASS, artifacts byte-identical to the earlier candidates.

### Production guard finding — BLOCKED (owner decision)

Doctor `db.identity` FAIL: `connected production database refused: the account has privileges outside its FLOW schema`. Cause (verified): MariaDB 12.3.3's installer-default grants to the **PUBLIC** role — all table privileges on `test`.* and `test\_%`.* — apply to **every** account on the server, so every FLOW account (including the production runtime) effectively holds privileges outside its schema. `SHOW GRANTS` (the policy's reading) includes PUBLIC; the provisioning check used `SHOW GRANTS FOR CURRENT_USER()`, which does not. The guard is correct and was not weakened. It blocks every database-facing deployment step (rehearsal/production migration, backup, runtime start).

Impact facts: the only matching database is `test` — empty (`db.opt` only, created at install 2026-08-22, never written). MariaDB cannot subtract a PUBLIC grant per account; the fix is server-wide.

Prepared: `scripts/flow-db-harden-public.ps1` (reuses the verified provisioning library: lock, admin session file validated before use, cleanup on every exit). Checks without administrator that exactly the two known default grants exist and the test databases hold no tables (stops otherwise), then `REVOKE ALL PRIVILEGES ON test.* / test\_%.* FROM PUBLIC` (no database dropped, no account changed), then verifies without administrator that PUBLIC holds nothing and all 9 FLOW accounts' full `SHOW GRANTS` are exactly USAGE + own schema. `-Rollback` re-grants exactly the two defaults. Tested from `C:\Windows\System32` with `flow_prod_app` as stand-in administrator: pre-checks pass (2 known grants, 0 tables), admin session opens, REVOKE denied (no change possible), cleanup complete; verification function flags all 9 accounts today as expected. Not executed for real (shared server change).

Owner options: **A (recommended)** approve and run the hardening once (one administrator entry); **B** approve a narrow, documented guard exception for exactly these two PUBLIC defaults (no administrator; FLOW accounts keep the ability to use `test`/`test_*` databases).

### Next executable actions after the decision

Doctor → rehearsal (`flow-deploy.ps1 -Target rehearsal -Step identity,migrate,control-init,start,verify,stop`, elevated, PM2 guard) → backup + restore drill → production migrate + control-init (EMERGENCY_STOP) → owner bootstrap → passive start + verify → promote/persist → local + public HTTPS health → non-interference.

## Session 3 (continued) — 2026-12-01 21:55–22:20 +07:00 — Option A (PUBLIC hardening): impact assessment and verified tooling

Owner decision: **Option A** (remove the two installer-default PUBLIC grants; strict guard unchanged; Option B not implemented).

### Shared-server impact assessment (read-only)

- PUBLIC holds exactly two grants: all 18 table privileges on `test`.* and on `test\_%`.* (installer defaults). Captured write-once in `shared\evidence\mariadb-public-grants-original.json` (22:13).
- Schemas on the server: `pdabliss_flow*` (5), `s2apayroll`, `s2a_erp_main`, `s2a_erp_test`, `s2a_erp_restore_test`, `s2_nas`, `test`, system schemas. Only **`test`** matches (`test\_%` requires the prefix `test_`; `pdabliss_flow_test`, `s2a_erp_test`, `s2a_erp_restore_test` do not match). `test`: 0 tables, 0 routines, 0 events, only `db.opt` since install (2026-08-22).
- Application configuration: production MariaDB apps use `s2_nas` (s2-nas-backend), `s2apayroll` (s2apayroll-backend), `s2a_erp_main` (S2A ERP); ERP test config uses `s2a_erp_test` (not matched). Payroll's `mysql://test:test@localhost:3306/test` strings are placeholders in unit tests that mock Prisma ("nothing connects anywhere").
- Deployment/backup scripts: payroll dumps name `s2apayroll` explicitly and refuse `--all-databases`; `DatabaseDumpTool.ps1` only locates `mysqldump`; no scheduled task dumps MariaDB or uses `test`.
- Current MariaDB clients (:3306): s2-nas-backend, s2apayroll-backend.
- **Baseline** (22:00): `shared\evidence\20261201-220034-baseline-pre-public-hardening.json` (23 PM2 apps, 22 online; MariaDB apps online, 0 restarts; 4 services; 21 public hostnames) and DB-backed health (`…-mariadb-app-health-pre-hardening.json`): payroll `/api/health` database=connected, ERP `/api/health` db=up, NAS `/api/health` database=connected.
- Result: **no dependency on the two PUBLIC grants found.**

### Hardening tooling (rebuilt on the verified library)

- `Invoke-FlowPublicHardeningCore` in `flow-provision-lib.ps1`; `flow-db-harden-public.ps1` is a thin entry (lock, trap, log). One shared admin prompt `Open-FlowAdminSession` now serves both owner scripts (no second credential implementation).
- Reads (PUBLIC grants, objects, effective grants) run as the FLOW runtime account; admin session only when a grant is present. Original grants recorded once and the only rollback source; statements validated by a strict pattern (`GRANT … ON test|test\_% .* TO PUBLIC`); revokes only grants still present, one at a time (resumable); all privilege rows of the server captured before and after inside the admin session and compared as sets: only PUBLIC rows on the two default databases may disappear; final check: PUBLIC empty and all 9 FLOW accounts' effective `SHOW GRANTS` = USAGE + own schema.

### Test evidence (final code)

| Kind                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Result               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| STATIC (incl. collision check over all 3 scripts)                                                                                                                                                                                                                                                                                                                                                                                                                               | 3/3                  |
| REAL (`mariadb.exe`, read-only, runtime account): previous 15 + PUBLIC read/parse/validate, object count, effective-grant classification, 10 consecutive reads                                                                                                                                                                                                                                                                                                                  | 22/22                |
| SIM: provisioning 15 + hardening 16 (first run, idempotent re-run, exact rollback, no-op rollback, **14 failure-injection cases** before/after the first revoke, after both, verification, after admin login × cleaned-up/killed → resume; partial-revoke rollback; interrupted rollback; unknown/non-default grants, objects present, wrong admin password, unrelated privilege change detected, rollback without evidence, rollback with differing state, validator refusals) | 34/34 (incl. static) |
| Matrix: elevated from System32 / profile / D:, non-elevated from System32 / profile                                                                                                                                                                                                                                                                                                                                                                                             | 53/53 each           |
| Real entry script from System32, stand-in admin: pre-checks, evidence capture, admin session, then admin-only inventory denied → stop before any REVOKE, PUBLIC unchanged (2), no files, lock released                                                                                                                                                                                                                                                                          | as expected          |

**Not executable without the administrator:** the admin-session privilege inventory, `REVOKE … FROM PUBLIC`, and the rollback `GRANT`. Their orchestration, failure handling and verification are covered by SIM; the non-admin read and verification paths by REAL.

### Next checkpoint

Owner runs `flow-db-harden-public.ps1` once (one masked admin login). Agent then verifies PUBLIC, the 9 accounts, unrelated grants (fingerprint in the log), MariaDB app health vs. baseline, the doctor's strict guard, and continues EP05.

## Session 3 (continued) — 2026-12-01 22:41–23:00 +07:00 — PUBLIC hardening verified; rehearsal, backups, passive production deployment

### PUBLIC hardening (owner run 22:41, `logs\harden-public-20261201-224128.log`) — independently verified

633 privilege rows before, 597 after: removed only the 36 PUBLIC rows on `test` / `test\_%`, 0 other rows removed, 0 added. Independent (non-admin) checks: PUBLIC holds 0 grants; all 9 FLOW accounts exact by own and by effective grants; 0 objects in test databases; no temporary files. Shared health vs. `baseline-pre-public-hardening`: non-interference PASS (23 PM2 apps, services, ports, 21 hostnames unchanged); payroll `database=connected`, ERP `db=up`, NAS `database=connected` — identical. Strict FLOW guard: doctor `db.identity` **PASS** (no guard change).

### Rehearsal (`pdabliss_flow_rehearsal`, 36768/36769, not routed) — three real defects found and fixed

1. **Gateway never bound under PM2**: `gateway.js` starts only when `argv[1]` is itself; PM2 fork mode loads scripts through `ProcessContainerFork.js`. Fix: `apps/api/src/gateway-main.ts` (always starts) used by the ecosystem; regression test loads it from another module (proven: old entry never listens, new entry listens).
2. **Session token leaked into FLOW process env**: PM2 7.0.4 ignores a boolean `filter_env` (`Common.js:182` tests `filter_env.length`) and copied the caller's whole environment (incl. `CLAUDE_CODE_MESSAGING_TOKEN`). Fix: the pm2 CLI runs with a cleared, allow-listed environment (`Invoke-FlowPm2Cli`); verify/doctor fail on any secret-like or non-allow-listed env key (allowed launch-chain keys: `PROMPT`, `PWD`, process name).
3. **Control row seeded RUNNING by the committed EP03 migration** (`control-init` never changes an existing row): the deploy step now applies the audited, never-resuming `emergency-stop`. Also `-Step a,b,c` now works under `powershell -File`.

Gates after the code change: lint, typecheck, Prettier, **377 unit tests** (376 + regression). Commits `0d54d5b`, `8e7056a` (pushed).

Rehearsal on candidate `20261201-225022-flow-0d54d5b`: identity, migrate (4 applied earlier; no-op), control EMERGENCY_STOP, start, **verify 31/31**, stopped and removed (no FLOW rehearsal process left).

### Backups

- Rehearsal: encrypted backup → verify (checksum + GCM) → **isolated restore drill** into `pdabliss_flow_restore`: 26 tables, row counts match, 4 migrations, 33 FKs, FK checks on, restored control EMERGENCY_STOP, 0 undispatched deliveries.
- Production: first manual backup verified before any process started; task **`PDA BLISS FLOW Backup`** registered (SYSTEM, daily 03:15) and run once as SYSTEM: backup + verify OK (proves SYSTEM access to configuration and key). Doctor `backup.latest` HEALTHY (2 copies), `backup.schedule` Ready.
- Note: `backup.key` is created without its own protected ACL; it inherits from the protected configuration folder (effective: `This PC` + SYSTEM only).

### Passive production deployment — VERIFIED

- Candidate **`20261201-225022-flow-0d54d5b`** (pushed commit; npm 11.21.3; all scans PASS; web/worker/shared artifacts byte-identical to earlier candidates, api changed only by `gateway-main`).
- Pre-production baseline `20261201-225330-baseline-pre-production-deploy.json`.
- Production: identity PASS; **migrations: 4 applied** (26 tables, 33 FKs); control **EMERGENCY_STOP** (audited, seconds after the migration seed, no FLOW process existed); `flow-api` + `flow-gateway` started under daemon 2228 via the PM2 guard; **verify 32/32 PASS** (release identity, env hygiene, loopback-only 6768/6769, served artifact = release, SPA routes, boundaries, webhook 503, control EMERGENCY_STOP, worker not registered); **promoted** (`CURRENT_RELEASE.txt`, `deploys.log`); **persisted** (`pm2 save` only after the dump diff check; previous dump backed up as `dump.pm2.flow-ep05-20261201-225427.bak`; 23 unrelated apps unchanged by name/status/script/cwd; FLOW entries contain no secret-like or session keys; worker not persisted).
- **Public HTTPS** via Cloudflare (`flow.pdabliss.com` → `127.0.0.1:6769`, route unchanged): 14/14 (health 200 `ok`, SPA 200, API 401, webhook 503, dev/source/manifest 404, CSP/X-Frame/nosniff/Referrer headers). Recommendation (shared Cloudflare zone setting, not changed): HSTS header is not present.
- **Final doctor: 28 PASS, 0 FAIL/BLOCKED.** **Final non-interference: PASS** (vs. pre-production baseline); payroll/ERP/NAS DB health identical. PM2: daemons 2228 + orphan 32820 untouched, `pm2.pid` unchanged, 25 apps (24 online; `pos-app` stopped pre-existing).

### Phase status

| Phase                                   | Status                                                                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| E–F DB provision + migrate              | **PASS** (provisioned 21:06; PUBLIC hardened 22:41; production migrated 22:53)                                                                 |
| G PM2 passive                           | **PASS** (verify 32/32, promoted, persisted)                                                                                                   |
| H Cloudflare                            | **PASS** (route verified, public HTTPS 14/14)                                                                                                  |
| I–K Security / backup / monitoring      | **PASS** (guard strict; nightly encrypted backup + restore drill; doctor)                                                                      |
| L Passive acceptance                    | **PASS** except owner bootstrap (below)                                                                                                        |
| Owner bootstrap                         | **AWAITING OWNER**: one LINE sign-in to FLOW, then agent runs `recent-signins` → owner compares masked ID → `bootstrap-owner <uuid> --confirm` |
| M Disabled worker / N–O LINE activation | NOT_STARTED — each requires separate explicit owner approval                                                                                   |

Real LINE messages sent in EP05: **0**. Outbound DISABLED, control EMERGENCY_STOP, worker not registered, webhook unconfigured (503), LINE Login not published, Rich Menu and group delivery untouched.

## Session 3 (continued) — 2026-12-01 23:28–23:35 +07:00 — secure Platform Owner bootstrap

- **Pre-checks (read-only, production):** release `20261201-225022-flow-0d54d5b`; `deployment-state`: production, control EMERGENCY_STOP v2, **0 owners**, 1 user (PENDING). Authentication evidence: production API logged LINE-verified sign-ins `POST /api/auth/line → 200` at 23:27:07 and 23:28:09. `recent-signins`: exactly one account, masked LINE ID **U5e70…8cbf**, PENDING/USER, 23:28:09. Pre-state counts in `shared\evidence\20261201-pre-owner-bootstrap-counts.txt` (1 user, 1 identity, 1 access request, 0 workspaces/members/destinations/deliveries).
- **Owner confirmation:** the owner confirmed in the approval dialog that U5e70…8cbf matches "Your user ID" in the LINE Developers console. No action was taken before this confirmation.
- **Bootstrap:** the account id was taken only from the single `recent-signins` row with the confirmed masked ID; `flow-admin bootstrap-owner <uuid> --confirm` → `User U5e70…8cbf: promoted` (refuses whenever an active owner exists; requires a LINE sign-in within 30 minutes).
- **Verified (read-only, runtime account; `shared\evidence\20261201-post-owner-bootstrap.txt`):** owner ACTIVE/OWNER, authzVersion 3 (earlier sessions invalidated by design); 1 user total (no other account); 1 PERSONAL workspace with 1 membership (owner, ADMIN); 1 PRIVATE_USER destination belonging to the owner; the owner's access request APPROVED; 0 invitations, 0 destination grants, 0 deliveries, 0 appointments; control **EMERGENCY_STOP**; audit `owner.imported` (resource user, actor server console) in addition to `access.requested` and `notification.control.emergency_stop`.
- **Administration access:** pending the owner reopening FLOW from LINE (new session after the authorization bump); the agent then confirms `/api/v1/me` and `/api/v1/admin/*` → 200 in the API log.

### Remaining controlled activation (each needs separate explicit owner approval; none started)

1. Owner reopens FLOW from LINE and opens Admin (confirms administration access).
2. LINE Messaging secrets (channel secret, channel access token) entered masked with `scripts\flow-set-secret.ps1` — prerequisite for webhook signature verification and quota read.
3. Webhook: LINE console webhook URL `https://flow.pdabliss.com/api/line/webhook` + enable (currently 503 by design).
4. Worker (M): register `flow-worker` with `FLOW_OUTBOUND_MODE=DISABLED` first; the activation gate re-measures time sync.
5. Canary: owner-approved token `owner-approved:production:<session>`, ≤2 private ACTIVE destinations, cap ≤3 (default 1), window ≤2 h; control changed to RUNNING only from the Owner Console.
6. LINE Login publication, Rich Menu, group delivery — separate decisions.
   Optional (shared settings): HSTS on the Cloudflare zone; removal of the inert PM2 daemon 32820 (EP05-PM2-DAEMON.md §3).

Real LINE messages sent in EP05: **0**.

## Session 3 (continued) — 2026-12-01 23:38 → 2026-12-02 20:06 +07:00 — owner administration acceptance; activation prepared

### Owner administration acceptance — PASS

- Production API log after the bootstrap (23:37:57–23:38:44): 38 API requests, **all 2xx, 0 server errors**, empty error log — `GET /api/v1/me` 200 ×16, `GET /api/v1/admin/{overview,summary,users,workspaces,access-requests}` 200 ×17, `/api/v1/today` 200, `/api/auth/session` 200.
- Database (read-only): owner **ACTIVE / OWNER**, authzVersion 3 (current); 2 active sessions, both used after the promotion; 1 user in total.
- **Correction** to the bootstrap entry: the authzVersion bump does _not_ end sessions. It is an optimistic-concurrency guard for authorization-changing writes (`policy.ts` `lockAuthorizationTarget`); sessions end only on suspend/revoke. Authorization is evaluated per request from the database, which is why the owner reached the Administration Center without a new LINE sign-in.
- Step-up: `lineAuthenticatedAt` is empty on both sessions (no fresh LINE token at those sign-ins). `POST /api/v1/admin/notifications/control` (delivery control) and membership-role removal require a LINE sign-in within the last 15 minutes — any control change must follow a fresh sign-in from LINE.
- Delivery state unchanged: control EMERGENCY_STOP v2; 0 deliveries, 0 worker heartbeats, 0 webhook events, 0 group destinations; configuration `FLOW_OUTBOUND_MODE=DISABLED`; LINE Messaging credentials not configured; public webhook 503; worker not registered.

### Activation preparation (production not changed)

- Same PM2 defect found in the worker entry (`index.js` direct-run check never fires under `ProcessContainerFork.js`: online, never ticking). Fixed with `apps/worker/src/worker-main.ts` + regression test (new entry runs `main()`, old entry provably does nothing). Gates: lint, typecheck, Prettier, **379 unit tests**. Commit `304fb78`.
- `flow-deploy.ps1` gains `worker-start` (DISABLED only; gates: control EMERGENCY_STOP, configuration DISABLED, |clock offset| < 1 s), `worker-verify` and `worker-stop`.
- Rehearsal found that PM2 honours `autostart: false` on every start of an app; the ecosystem now enables the worker's autostart only when the launch environment carries `FLOW_PM2_START_WORKER=DISABLED`, set solely by `worker-start` (a plain `pm2 start` of the ecosystem never starts the worker). Commit `98c8275`.
- Candidate **`20261202-200256-flow-98c8275`**: all scans PASS. Rehearsal: verify 33/33; worker-start + worker-verify **42/42** (DISABLED, clean env, no live test, no errors); heartbeat mode DISABLED, 3 ticks, **0 deliveries**, control EMERGENCY_STOP; graceful IPC stop (heartbeat stopped); no rehearsal process left.
- Production doctor (read-only, 20:05): 27 PASS, 0 FAIL — still release `0d54d5b`, worker not registered.
- Owner checklist: [EP05-ACTIVATION-CHECKLIST.md](EP05-ACTIVATION-CHECKLIST.md) (stages 1–6 in dependency order with exact commands, console settings, approval phrases and containment).

Real LINE messages sent in EP05: **0**.

## Session 4 — 2026-12-03 12:31 +07:00 — resumed after usage-limit interruption

- Git: `main` = `origin/main` at `5990379`, working tree clean, no stash: no unfinished work was lost. The worker fix (`304fb78`, `98c8275`) and the activation checklist (`5990379`) were complete and pushed before the interruption; no code changed since, so tests and the rehearsal were not repeated.
- Production doctor (read-only, 12:31): **28 PASS, 0 FAIL** — release `0d54d5b`, flow-api/flow-gateway online r0, env hygiene 0/0, outbound DISABLED, worker not registered, backup HEALTHY (9.3 h), clock offset 0.021 s. Evidence `shared\evidence\20261203-123105-doctor-production.json`.
- `config.line-secrets` **0/2**: stage 1 owner input not yet given. Next step is the owner's (checklist stage 1); nothing activated.

Real LINE messages sent in EP05: **0**.

## Session 4 — 2026-12-03 12:44 +07:00 — Stage 1 approved ("Approve stage 1: LINE credentials"); paused on a missing credential

- Credential file `production.env`: protected ACL (inheritance off; SYSTEM + This PC only, owner Administrators) on the file and both parent folders — PASS.
- `LINE_CHANNEL_ACCESS_TOKEN`: present (stored 12:41:30 per `logs\secret-changes.log`), format OK. Validated read-only against LINE (token sent only to `api.line.me`, never printed): `GET /v2/bot/info` 200 — bot **Sally | PDA BLISS** `@138zyggc` (FLOW's bot, userId U2cf9…5b40), chat mode; quota limited 300/month, consumption 0. Webhook endpoint at LINE: an old development quick-tunnel URL, `active=false` (replaced in stage 2).
- `LINE_MESSAGING_CHANNEL_SECRET`: **absent** — no audit-log entry, so the owner's run ended at the script's format check (32 lowercase hex) or was cancelled; nothing was written. `flow-set-secret.ps1` now prints the shape of a rejected value (length and character classes, never the value) so a repeat failure can be diagnosed; tested on a temporary copy (reject and accept paths). That test wrote one rehearsal line to `secret-changes.log`; a correction line was appended (real `rehearsal.env` unchanged).
- Release `20261202-200256-flow-98c8275`: identity PASS (artifacts = manifest; no app/package/deploy change since commit `98c8275`). Non-interference baseline `shared\evidence\20261203-124353-baseline-pre-stage1.json` (23 shared PM2 apps, 21 public hostnames).
- Deployment deliberately **held** until the channel secret is present: the API loads credentials at start, so deploying now would require a second restart, and the webhook would still answer 503. Production unchanged (release `0d54d5b`, EMERGENCY_STOP, outbound DISABLED, worker not registered).

Real LINE messages sent in EP05: **0**.

## Session 4 — 2026-12-03 12:46–12:51 +07:00 — Stage 1 COMPLETE (LINE credentials + release 98c8275)

- Owner stored `LINE_MESSAGING_CHANNEL_SECRET` at 12:46:19 (`secret-changes.log`). Independent check (values never printed): both keys present once, formats valid, the secret equals no SECRET value in the other FLOW env files; file and both parent folders protected (SYSTEM + This PC only, inheritance off). Token read-only re-check: `GET /v2/bot/info` 200 (Sally | PDA BLISS `@138zyggc`), quota limited 300, consumption 0.
- Deployment (elevated, shared daemon 2228): `identity,start,verify` on `20261202-200256-flow-98c8275` — **33/33 PASS** (both apps online r0 from this release, env hygiene 0/0, worker not registered, loopback listeners, served artifact = release, all boundaries, control EMERGENCY_STOP, API start-up identity). Evidence `shared\evidence\20261203-124811-verify-production.json`. API start-up: auth, webhook and messaging-read **configured**; API and gateway error logs empty.
- Unsigned `POST /api/line/webhook` → **401 `SIGNATURE_MISSING`** locally and publicly (was 503); public `/api/health` 200.
- Local signed self-test with 0 events (writes nothing): valid signature + Sally destination 200 `received 0`; other destination 403; tampered body 401.
- **LINE's own webhook test** (`POST /v2/bot/channel/webhook/test` with `endpoint` = `https://flow.pdabliss.com/api/line/webhook`; does not change the channel's configuration): **success, HTTP 200** — the stored secret matches LINE's. Configured endpoint before and after: old development quick-tunnel URL, `active=false` — unchanged.
- `promote` (CURRENT_RELEASE = `98c8275`, deploys.log from `0d54d5b`) and `persist` (only FLOW api/gateway differed; dump backup kept; dump 25 apps, worker not persisted) — PASS.
- Non-interference vs `20261203-124353-baseline-pre-stage1.json`: **PASS** (23 shared PM2 apps, services, ports, 21 public hostnames). Doctor **28 PASS, 0 FAIL** (`20261203-124849-doctor-production.json`): release `98c8275`, line-secrets 2/2, db identity/migrations (4 applied, 0 pending) PASS, backup HEALTHY; PM2 daemons 2228 + 32820 and `pm2.pid` untouched.
- Database: control EMERGENCY_STOP v2, 1 owner, 1 ACTIVE user, 0 deliveries.
- Checklist corrected: the owner's private-chat destination is created `ACTIVE` at LINE sign-in (not by the webhook); the webhook adds friend status. Stage 2 owner steps made exact.

Real LINE messages sent in EP05: **0**.

## Session 4 — 2026-12-03 12:53–12:57 +07:00 — Stage 2 COMPLETE (webhook)

- Owner approval "Approve stage 2: webhook"; owner set the webhook URL, Verify = Success, Use webhook = ON.
- LINE configuration (read-only `GET /v2/bot/channel/webhook/endpoint`): `https://flow.pdabliss.com/api/line/webhook`, **active=true**. LINE consumption 0.
- FLOW API log: owner's Verify at 12:53:29 → `POST /api/line/webhook` **200** (LINE-signed, destination = Sally). Since stage 1 only the agent's own probes (unsigned 401, self-test 200/403/401, LINE test 200). No 5xx; API and gateway error logs empty.
- Database (read-only transaction, `flow_prod_app`): `webhook_events` columns are `eventId, type, sourceType, receivedAt, expiresAt` only — no message text, no LINE ids (7-day retention); 0 events recorded (an empty Verify payload records nothing). `line_friends`: no rows. Owner ACTIVE/OWNER; private destination ACTIVE (created at sign-in); destinations: 1 PRIVATE_USER, 0 groups. Control EMERGENCY_STOP v2; deliveries 0; heartbeats 0; no audit entries since 12:51.
- Owner friendship: LINE `GET /v2/bot/profile/{owner}` **200** (owner is Sally's friend; display name not printed or stored). Being a friend since before the webhook, no follow event exists, so FLOW shows friend status "unknown" (expected; only a signed unfollow blocks delivery). Optional real-event check: owner sends Sally one message → one `message` event (type only).
- Doctor **28 PASS** (`20261203-125556-doctor-production.json`); non-interference **PASS** (`20261203-125547-noninterference.json`); flow-api/flow-gateway online r0.
- Stage 3 prepared (checklist): production has 0 appointments / 0 reminder rules, so the DISABLED worker will find nothing due.

Real LINE messages sent in EP05: **0**.

## Session 4 — 2026-12-03 13:13–13:20 +07:00 — Stage 3 COMPLETE (worker DISABLED)

- Owner approval "Approve stage 3: worker DISABLED".
- Real webhook event (owner's message to Sally, 13:13:41): `POST /api/line/webhook` 200 in 43 ms; one `webhook_events` row — `type=message`, `sourceType=user`, `receivedAt 2026-12-03 06:13:41.349` UTC, `expiresAt` +7 days. Nothing else stored: no text, no LINE id (the log carries a keyed-hash `ref` only; 0 log lines with a LINE user id or text). Friend registry unchanged (only follow/unfollow change it). Note: a diagnostic read with a driver time-zone option first showed the time shifted by 7 h; the raw column value is correct UTC (agent query artefact, not a FLOW defect).
- `flow-deploy.ps1 -Step identity,worker-start,worker-verify` on `98c8275`: gates PASS (control EMERGENCY_STOP, configuration DISABLED, max |offset| 0.028 s, W32Time running); `flow-worker` online r0; worker-verify **10/10** (this release, clean env, mode DISABLED, start-up log `liveTest: null`, 0 warnings/errors, control EMERGENCY_STOP, api/gateway unaffected). Evidence `shared\evidence\20261203-131507-worker-verify-production.json`.
- Heartbeat (`worker_heartbeats`): mode DISABLED, 15 s ticks (~6 ms), `lastProviderSuccessAt` null, no error class. Admin health computed by the release's own `workerState()` on the live rows: `running`, `DISABLED`, clock `not-configured`, `safeToDispatch: false`, `liveTest: null`.
- Outbound impossible: the push client is constructed only in LIVE_TEST (`worker-runtime.ts`); the worker's PM2 env pins `FLOW_OUTBOUND_MODE=DISABLED` and has no secret-like keys. 0 appointments, 0 reminder rules, 0 deliveries, 0 quota rows, 0 group destinations; LINE consumption 0.
- Persistence: `dump.pm2` hash identical before/after (worker not persisted); `pm2.pid` 32820 unchanged; daemons untouched; PM2 now 25 apps under 2228.
- Doctor: `worker.state` previously reported AWAITING_APPROVAL for any online worker; it now passes only for an online **DISABLED** worker whose release has a passing `worker-verify` in the deployment journal (any other mode → FAIL). Doctor **28 PASS, 0 FAIL, 0 AWAITING** (`20261203-131623-doctor-production.json`); non-interference **PASS** (`20261203-131549-noninterference.json`).
- Stage 4 prepared (checklist): the PM2 definition pins DISABLED and process env overrides the config file, so a canary needs a reviewed tooling change and a new release, built only after approval. Single destination: owner's private chat `b924c380…541f`.

Real LINE messages sent in EP05: **0**.

## Session 4 — 2026-12-03 17:30–18:31 +07:00 — Stage 4 COMPLETE (single private canary)

- Owner approval "Approve stage 4: canary owner-canary-1 cap 1 window 60" (one notification, owner's verified private chat only, 60-minute window from canary start; the owner switches delivery to RUNNING).
- Tooling (commit `9f7812e`, pushed):
  - Engine: a deployment canary counts **every attempt** of its session against the cap (`countEveryAttempt`, FAILED included); the count is a database aggregate, so it holds across retries, restarts and new processes. Test proves a rejected attempt spends the cap and a restarted worker sends nothing (MemoryStore + MariaDB), and an expired window suppresses (`live-test-window-closed`).
  - `flow-admin canary-preflight` (read-only): control EMERGENCY_STOP; destination exists, PRIVATE_USER, ACTIVE and is the active OWNER's own chat (LINE identity = chat target); friend registry not BLOCKED; LINE profile 200; quota remaining ≥ cap; single-use session (no delivery under the label); no reminder already due in the window. `canary-status`: sanitized ledger (no LINE ids, no content).
  - PM2 definition: LIVE_TEST only for a complete target- and session-bound launch (`FLOW_PM2_START_WORKER=LIVE_TEST` + five non-secret values), `autorestart: false`; canary keys allowed on the worker only.
  - `flow-deploy.ps1`: `worker-canary` (approval phrase must equal the values; single-use label in the journal; promoted + verified release; config file DISABLED; clock < 1 s; preflight; launch; verification; automatic containment on any failure), `worker-canary-watch` (ends the canary as soon as the cap is used and nothing is in flight or awaiting retry, at window end, or if the worker exits), `worker-canary-end`. Doctor accepts a LIVE_TEST worker only as the journalled canary inside its window. `worker-verify` counts only log lines since the current worker started.
  - Tests: unit suites 93/14/204/10/61/6 PASS (incl. 5 preflight refusal tests, 3 PM2-definition tests); MariaDB suite 87/87 PASS; typecheck, lint, Prettier clean.
- Rehearsal (`flow-reh-*`, release `20261203-175224-flow-9f7812e`, no LINE token): verify 35/35, worker DISABLED 9/9; R1 phrase/values mismatch → BLOCKED; R2 cap 4 / window 180 → BLOCKED; R3 unknown destination + no token → preflight BLOCKED; R4 real PM2 LIVE_TEST launch → worker refused ("LIVE_TEST requires a LINE channel token"), restarts 0, no secret/unexpected env keys (PM2 7.0.4 shows the label `waiting restart`, but `God.js` schedules no restart when `autorestart` is false); R5 `worker-canary-end` → EMERGENCY_STOP + worker DISABLED; R6 watch without a launch → refused; R7 worker-verify 7/7. Rehearsal stopped; `dump.pm2` unchanged.
- Production release: worker-stop (98c8275) → identity, migrate (nothing pending), control-init, start (API/gateway only), verify **35/35**, promote, persist (25 apps; worker not persisted; dump written 17:58:20, not since) → worker-start/verify DISABLED 9/9 → doctor 29 PASS → non-interference PASS (`20261203-175928-noninterference.json`). Public health 200, unsigned webhook 401.
- Canary: `worker-canary` 18:00:07, all gates PASS (control EMERGENCY_STOP, |offset| 0.039 s, owner's own ACTIVE chat `b924c380-0225-450b-8a41-d96feb02541f`, LINE friend, remaining 300, 0 due in window, session unused); worker LIVE_TEST r0, autorestart off, until 11:59:47Z; quota refresh ok; doctor 29 PASS with the canary online.
- Run (audit + ledger): owner `notifications.resumed` 18:25:07; reminder materialized 18:27 (fire 18:30:00); ACCEPTED 18:30:02.49 — HTTP 200, attempts 1, LINE request id recorded, cost 1, session `owner-canary-1`; server-console `notification.control.emergency_stop` 18:30:03.99 (control v4); canary worker stopped, worker DISABLED 18:30:27 (`worker-canary-end` PASS).
- Verification: exactly 1 delivery in the database (ACCEPTED, owner's chat), 0 to any other destination, 0 groups, no retry or second attempt; quota month 2026-12 committed 1, reserved 0; LINE consumption **0 → 1** (limit 300); worker-verify 7/7; doctor 29 PASS; non-interference PASS (`20261203-183113-noninterference.json`); `pm2.pid` 32820; canary worker error log empty.
- Owner acceptance: see the next entry.

Real LINE messages sent in EP05: **1** (the approved canary).

## Session 4 — 2026-12-03 18:31–18:40 +07:00 — Stage 4 owner acceptance

Owner statement: notification from Sally received at 18:30 on 2026-12-03 in the private chat; appointment "ทดสอบระบบแจ้งเตือน Sally", 18:40, reminder 18:30; the Flex Message showed the correct title, date and time; its detail link opened the correct appointment.

Independent verification (read-only database transaction as `flow_prod_app`, worker log, LINE read-only API, PM2; times UTC+7):

- Appointment `a517b23f-…d572f`: title matches the owner's statement; start 18:40 (11:40Z); created by the OWNER 18:27:21.709 (`appointment.created`); cancelled by the OWNER 18:30:43.189 after delivery (`appointment.cancelled`, version 2 — rules recalculated to CANCELLED; the accepted delivery is unaffected).
- Reminder rules saved: (0) CALENDAR same day 06:00 → fire 06:00; (1) RELATIVE 60 min before → fire 17:40; (2) CALENDAR same day 18:30 → fire 18:30. Rules 0 and 1 were already past at creation: the scheduler marks a rule PAST when its fire time is less than `REMINDER_MIN_LEAD_MS` (60 s) ahead (`packages/shared/src/reminder-rules.ts:183`, "never delivered"), and materialization only covers fire times from now − 10 min (`engine.ts` `materialize`). The worker tick at 18:27:31 materialized exactly **1** delivery; no delivery row exists for 06:00 or 17:40.
- Delivery `1c868d26-…a27` (the only row in `notification_deliveries`): rule CALENDAR 18:30, destination `b924c380-0225-450b-8a41-d96feb02541f` (PRIVATE_USER, the owner's chat); created 18:27:31.304; fire/nextAttempt 18:30:00.000; expires 18:40:00; firstAttemptAt **18:30:02.113**; acceptedAt/completedAt **18:30:02.487** (374 ms); status ACCEPTED; **HTTP 200**; LINE request id recorded (not printed); attempts **1**; maybeSent 0; cost 1; reserved 0; quota month 2026-12; mode LIVE_TEST; session `owner-canary-1`; template `morning`.
- Worker log: 18:30:02.082 quota refresh ok; 18:30:02.494 tick `claimed 1, outcomes {ACCEPTED: 1}`; no other claim, no retry, no error lines.
- Destinations: 1 in total (PRIVATE_USER, ACTIVE); 0 groups. No delivery to any other destination.
- Quota: `line_quota_months` 2026-12 — LINE read 18:30:01.611 providerUsed **0**, committed 1, reserved 0; LINE consumption API now **1** of 300 (0 → 1).
- Control audit: `notifications.resumed` by the OWNER 18:25:07.204; `notification.control.emergency_stop` by the server console 18:30:03.990 (1.5 s after acceptance; control v4, still EMERGENCY_STOP).
- Worker: canary worker stopped 18:30:07 (IPC shutdown); DISABLED worker started 18:30:17; now `flow-worker` online r0 mode DISABLED; worker-verify 7/7 (18:30:58).
- Unrelated applications: non-interference **PASS** at 18:35 (`20261203-183508-noninterference.json`: shared PM2 apps, services, ports, 21 public hostnames unchanged); `pm2.pid` 32820; `dump.pm2` last written 17:58:20 by the approved persist (25 apps, worker not included).

Stage 4 **ACCEPTED**.

### Owner UX observations (for the EP05 final review; no change made now)

1. **Administration Center navigation.** Add a direct link to the Administration Center from Settings and/or the Owner Console.
2. **Flex template for reminders shortly before an appointment.** `selectReminderTemplate` (`packages/shared/src/notifications.ts:276–279`) returns `morning` for every same-day CALENDAR rule regardless of its time, so the 18:30 reminder for an 18:40 appointment used the morning-summary layout. Candidate: for same-day calendar rules choose by the actual lead time (≤ 15 min → `urgent`, otherwise `countdown`), keeping `morning` for early-day times.
3. **Removing default reminders.** The saved rules were the two defaults (06:00 same day, 60 min before) plus the owner's 18:30; the defaults were not removed as intended (they were already past, so PAST and harmless here). Review the appointment form's default-reminder seeding (`apps/web/src/app/pages/AppointmentForm.tsx:275`, `prefs.defaultReminders`) and the remove control, and whether past defaults should be omitted on a same-day appointment.

### Stages 5 and 6 prepared (checklist)

- Stage 5 (LINE Login publication): owner console steps, effects (any LINE user can sign in, access stays per-user approved), agent checks, containment. Phrase `Approve stage 5: publish LINE Login`.
- Stage 6 (Rich Menu): read-only `inspect` — menu `richmenu-961bb231…` (`flow-main-v0`, 6 areas) uploaded, no default menu; stored image downloaded and byte-identical to the EP03 upload (SHA-256 `459a9423…`), saved as `shared\evidence\rich-menu-flow-main-v0.png`; production LIFF id equals the menu's; six routes 200. Activation = `set-default`, rollback `clear-default`. Phrase `Approve stage 6: Rich Menu` (after stage 5).

Real LINE messages sent in EP05: **1** (the approved canary). No message sent since.

## Session 4 — 2026-12-03 18:45–18:53 +07:00 — Stage 5 COMPLETE (LINE Login published)

- Owner approval "Approve stage 5: publish LINE Login"; owner changed the FLOW LINE Login channel to **Published** in LINE Developers. (Channel publication status is not readable with FLOW's credentials; the owner's console is the record.)
- Authentication configuration (public, `https://flow.pdabliss.com/api/auth/config`): 200 `{"authConfigured":true,"liffId":"2012804685-QPWPdFGL"}` — no secret, token, connection string or LINE user id; LIFF id equals the production configuration and the Rich Menu links.
- Public health: `/api/health` 200, `/` 200, SPA routes `/today`, `/appointments/new`, `/calendar`, `/groups`, `/history`, `/settings`, `/admin` 200.
- Protected data without a session: `/api/v1/me`, `/appointments`, `/workspaces`, `/admin/health`, `/admin/users`, `/admin/access-requests`, `/admin/notifications`, `/api/auth/session` → **401**.
- Sign-in endpoint `POST /api/auth/line`: foreign origin → 403 `ORIGIN_DENIED`; site origin with a forged token → 401 (`id-token-malformed`, rejected before any LINE call).
- Access-request workflow (code): first sign-in creates the account `NEW`, role USER (`identity.ts:155–164`); a request moves it to `PENDING`; only the owner's approval sets `ACTIVE` and creates the private chat destination (`identity.ts:256–261`); every v1 route requires `ACTIVE` by default (`v1.ts:167` → `context.ts:85`, 403 `ACCOUNT_<status>`). Re-run on this commit: `auth`, `permission-matrix`, `consolidated` suites **47/47** — incl. "denies by default; approve requires a live request", "pending users have a session but cannot reach protected endpoints and see no private data", "the same pending user cannot open duplicate requests", "access requests show a masked, server-verified LINE id".
- Database (read-only): 1 user — the owner, ACTIVE/OWNER, authzVersion 3, last sign-in 18:21; access requests: 1 APPROVED (the owner's); no new accounts or requests since publication; 1 private destination (owner); 0 groups; no audit events since 18:31. API log since 17:58: 146 lines, **0 5xx**, sign-ins: 2 approved (owner, before the canary) + 1 malformed (agent probe); API/gateway error logs empty.
- Safety: control EMERGENCY_STOP v4; worker online DISABLED (worker-verify 7/7); deliveries: 1 (the accepted canary); LINE usage 1/300 (unchanged).
- Doctor **29 PASS** (`20261203-185214-doctor-production.json`); non-interference **PASS** (`20261203-185220-noninterference.json`); `pm2.pid` 32820; `dump.pm2` unchanged since 17:58:20.
- Stage 6 re-checked read-only: no default rich menu; `richmenu-961bb231…` (6 areas) uploaded and unused.

Real LINE messages sent in EP05: **1** (stage 4 canary). None since.

## Session 4 — 2026-12-03 18:55–18:58 +07:00 — Stage 6 COMPLETE (Rich Menu active)

- Owner approval "Approve stage 6: Rich Menu" — activate the existing EP03 artwork.
- Pre-activation (read-only, LINE Messaging API; evidence `20261203-185642-rich-menu-pre-activation.json`): default rich menu **none** (404) — rollback = `clear-default`; menu list = `richmenu-961bb231bfc1262c1952a3b1c3f91874` only; `flow-main-v0`, 2500 × 1686, `selected: true`, chat bar "เมนู FLOW"; stored image 200, 200,017 bytes, SHA-256 `459a9423229ccd3a09ead3270dd923bdd16f21e279a8e93dcdb7ed22e9aef6ee` (= EP03 upload); six `uri` areas tiling the full image (3 × 833/834 wide, 2 × 843 high): วันนี้ → `/today`, เพิ่มนัดหมาย → `/appointments/new`, ปฏิทิน → `/calendar`, กลุ่มของฉัน → `/groups`, ประวัติ → `/history`, ตั้งค่า → `/settings`, all `https://liff.line.me/2012804685-QPWPdFGL/…`; no localhost, tunnel, http, dev, staging or rehearsal URL. Auth config `{"authConfigured":true,"liffId":"2012804685-QPWPdFGL"}`; health 200. Baseline: LINE usage 1/300, 1 delivery, control EMERGENCY_STOP v4.
- Activation 18:57:01: `rich-menu.js set-default richmenu-961bb231… --execute --confirm=richmenu-961bb231…` → LINE **200**. Node then exited with a libuv assertion (`UV_HANDLE_CLOSING`, Windows) — process exit only; the result was verified independently.
- Post-activation (evidence `20261203-185707-rich-menu-post-activation.json`; its `defaultBefore` field holds the default read at that moment): `GET /v2/bot/user/all/richmenu` → 200 **`richmenu-961bb231…`**; same single menu, image hash and six areas.
- Routes: `https://flow.pdabliss.com/<route>` 200 HTML and `https://liff.line.me/2012804685-QPWPdFGL/<route>` 200 for all six.
- Access: activation changes no FLOW account — users: 1 (owner, ACTIVE/OWNER); unauthenticated `/api/v1/me`, `/appointments`, `/workspaces`, `/admin/users`, `/admin/access-requests`, `/admin/notifications` → 401; new sign-ins remain `NEW`/pending until owner approval (stage 5 verification).
- No message sent: deliveries still 1 (the stage 4 canary); LINE usage **1/300 unchanged**; setting a default rich menu is not a message. Control EMERGENCY_STOP v4; worker DISABLED (worker-verify 7/7); worker error log empty since 18:31; API 0 5xx.
- Doctor **29 PASS** (`20261203-185743-doctor-production.json`); non-interference **PASS** (`20261203-185749-noninterference.json`); `pm2.pid` 32820; `dump.pm2` unchanged since 17:58:20.
- Pending: owner six-button mobile acceptance.
- Remaining requirements recorded in the checklist ("Remaining requirements after EP05 activation"): multi-user pilot, group pilot, permanent production delivery, automatic worker recovery, final UX polish (incl. the three stage 4 observations, Rich Menu labels, `rich-menu.js` exit on Windows).

Real LINE messages sent in EP05: **1** (stage 4 canary). None since.

## Session 4 — 2026-12-03 19:00–19:45 +07:00 — Sally premium experience (implemented, candidate staged, not deployed)

- Checkpoint verified first: Git clean at `1e84c59`; ledger 1 delivery (canary, ACCEPTED); control EMERGENCY_STOP v4; worker DISABLED (release `9f7812e`); LINE usage 1/300; default Rich Menu `richmenu-961bb231…`. Stage 4 owner acceptance (receipt and correct deep link) is on record above; no further real message is authorized.
- Implemented (details, procedures and owner decisions: `docs/EP05-SALLY-PREMIUM.md`): design tokens; the whole Flex family rebuilt (gradient hero, Sally avatar from the approved artwork, speech card, icon rows, single CTA, explicit backgrounds, shrink-to-fit hero value); new `approaching` template and timing-aware selection (the canary's 18:30 → 18:40 reminder now reads "อีก 10 นาที"; urgent only ≤ 5 min); 3 Sally framings + 24 icons from approved art; gateway serves `/line/sally/<name>.png`; Rich Menu v2 candidate (2500 × 1686 JPEG, 191 KB, same spec hash `d95cbcc832aa`, validator clean); Administration Center / Notifications links in Settings and Owner Console; clearer reminder editor (default vs custom, schedule summary, past-time explanation, visible remove) with unchanged reminder semantics; dev-only preview gallery with before/after.
- Commits `296f47c`, `ca1369d` (removed an intermediate render committed by mistake), `4f21ae9` (gateway fix found by rehearsal verification: every new image would have been 404).
- Gates: shared 102, API 204, web 64, worker 14, design-system 10, scripts 6, MariaDB 87/87; typecheck, lint, Prettier clean; production bundle excludes the gallery and the frozen EP03 builder; secret pattern and configured-value scans clean.
- Release candidate **`20261203-193412-flow-4f21ae9`** — rehearsal verify 35/35, 27/27 Sally images served as PNG, gallery 404; rehearsal stopped (first `stop` call needed a re-run — rehearsal tooling follow-up).
- Previews (simulated): `D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\evidence\ep05-sally-preview\` (light, dark, small screen, before/after, Rich Menu v2 + tap areas, current v0).
- Production unchanged: release `9f7812e`, control EMERGENCY_STOP v4, worker DISABLED, 1 delivery, LINE usage 1/300, Rich Menu default unchanged, `pm2.pid` 32820, `dump.pm2` unchanged since 17:58:20. No LINE request was made for this work.
- Awaiting owner: `Approve Sally redesign deploy`, then optionally `Approve Rich Menu v2`.

Real LINE messages sent in EP05: **1** (stage 4 canary). None since.

- 19:50: owner review page created locally (no publishing service): `D:\S2A_PROJECT\PDA_BLISS_FLOW\review\ep05-sally-premium\index.html` — before/after, all 20 scenarios (light, dark, small screen), Rich Menu current vs v2 candidate with tap areas, approval options; 11 local assets (previews, Rich Menu images, IBM Plex Sans Thai), 0 external references; opened in the default browser. Production unchanged.

- 20:05: portable owner review bundle (no publishing service, nothing uploaded): `D:\S2A_PROJECT\PDA_BLISS_FLOW\review\ep05-sally-premium\export\` — `sally-review-web.zip` (index.html + 11 assets, forward-slash entries; extracted to another folder it rendered with 0 broken images and the bundled font), 20 per-scenario PNGs at 2× (`flex\`), a 2550 × 5789 contact sheet, before/after of the production test and of four reminder types, current and v2 Rich Menu PNGs (2500 × 1686; the current one is byte-identical to LINE's stored image, SHA-256 `459a9423…`) and a side-by-side, plus `README.txt` with SHA-256 for every file. 27 files checked: valid PNG/ZIP signatures, non-empty, expected dimensions. Built by `scripts/sally-review-export.mjs` (headless Chrome via DevTools protocol, loopback only, synthetic data). Production unchanged; candidate `4f21ae9` untouched.

- 21:10: **final visual refinement** (owner request; commit `eebe0f1`): compact Flex (−28% height), intentional transparent Sally poses, non-repeating copy, production-test preview corrected to a private appointment; Rich Menu v3/v4/v5 added beside unchanged v2. Review set: `D:\S2A_PROJECT\PDA_BLISS_FLOW\review\ep05-sally-premium\export\final-refinement\` (39 files, SHA-256 in README). Nothing deployed, uploaded, activated or sent; EMERGENCY_STOP, worker DISABLED, EP03 Rich Menu default — unchanged. Awaiting owner selection.

## Session 5 — 2026-12-03 22:33–22:47 +07:00 — Refined Sally release deployed; Rich Menu V4 active

- Owner approvals: "Approve Sally redesign deploy" (refined premium Flex) and "Approve Rich Menu V4 — Sally Signature" (conditional on verified deployment). No new candidates; V2/V3/V5, EP03 menu and premium v1 (`4f21ae9`) preserved.
- Pre-deploy (read-only): doctor 29 PASS (`20261203-223307-doctor-production.json`); control EMERGENCY_STOP v4; worker DISABLED on `9f7812e`, no LIVE_TEST keys; ledger 1 delivery (canary, ACCEPTED, 0 in flight, 0 other destinations), quota month committed 1 / reserved 0; baseline `20261203-223351-baseline-ep05-final-predeploy.json` (23 PM2 apps, 21 hostnames).
- Gates on `a8bc4eb`: unit 105/14/204/10/64/6, MariaDB 87/87, typecheck, lint, Prettier, build + showcase exclusion, secret scan — all PASS.
- Release `20261203-223608-flow-a8bc4eb` (`20261203-223709-release-a8bc4eb.json`; configured-value scan 13 × 812 PASS). Rehearsal verify 35/35, Sally images 33/33, gallery 404, worker DISABLED 9/9, rehearsal removed.
- Backup `…20261203T154100Z-manual` verified + restore drill (0 problems).
- Production: worker-stop → identity, control-init (unchanged), start, verify **34/34** (`20261203-224151-verify-production.json`), promote 22:41:51, persist (25 apps, worker not persisted; 23 unrelated apps identical in the dump; 0 secret-like keys) → worker DISABLED **9/9** (`20261203-224226-worker-verify-production.json`).
- Public checks (`20261203-224700-ep05-final-public-checks.json`): Sally images 33/33 HTTPS byte-identical; 144 payloads from the deployed build valid, no leaks, deep links 144/144, images 14/14; webhook 401/401/401/400/403/200 (signed empty events → nothing recorded or sent); API 401 without session; six Rich Menu routes 200 (app + LIFF).
- Rich Menu V4: pre `20261203-224446-rich-menu-v4-pre-activation.json` (default `richmenu-961bb231…`, no owner override, usage 1/300) → create `richmenu-461eef90d2d671571d441ab45e8d26fb` (upload 200) → read-back `…224523…` (image SHA-256 `28af8691…` = approved file; six areas exact) → set-default 200 (libuv exit assertion afterwards, as in stage 6) → post `…224539…`: default **`richmenu-461eef90…`**, EP03 menu kept, owner override none, usage **1/300**.
- After: doctor 29 PASS (`20261203-224630-doctor-production.json`, release `a8bc4eb`, worker DISABLED); non-interference: one difference — port 2869 (Windows UPnP Device Host listener, manual-start service now stopped; not FLOW) — everything else equal (`20261203-224636-noninterference.json`). Ledger: 1 delivery, control EMERGENCY_STOP v4. `pm2.pid` 32820 unchanged.
- Pending owner: six-button check of V4 on the phone; first view of the refined Flex on a real device needs a separately approved canary.

Real LINE messages sent in EP05: **1** (stage 4 canary). None since.

## Session 5 (continued) — 2026-12-03 22:55–23:25 +07:00 — Revised strategy: internal beta preparation

- Owner decision: remaining acceptance through a controlled 7-day internal production beta (3–5 participants). Visual design frozen. No sending activated.
- Audit of prerequisites against the code: idempotency, no-catch-up expiry, send-time authorization, durable control, safe resume, quota ledger, privacy-safe payloads already present (EP03–EP05). Missing: a production sending mode, automatic stops, reboot persistence, a quota preflight, a status report.
- Implemented (`d6672c3`, `af5336d`):
  - PRODUCTION mode bound to `owner-approved:production:<label>` with expiry ≤ 120 days, refused on any other target; private chats only (groups always suppressed); monthly FLOW budget per quota month in the database; LINE quota reserve; hourly/daily circuit breakers; any DELIVERY_UNCERTAIN or ≥ 3 failures in a tick → audited EMERGENCY_STOP.
  - Tooling: PM2 PRODUCTION launch (complete approval or nothing starts; auto-restart with back-off); `worker-production` / `worker-production-end` / `worker-persist` (owner phrases); `persist` no longer blocked by a persisted worker; doctor accepts only the approved PRODUCTION launch and reports `worker.persistence`.
  - `flow-admin production-preflight` and `production-status` (read-only, counts only).
  - Fixes found during the work: emergency-stop audit metadata was silently dropped (keys not allow-listed); a possibly-sent retry stopped by expiry was recorded SUPPRESSED instead of DELIVERY_UNCERTAIN (LIVE_TEST too).
- Tests: unit 105/14/216/12/64/8, MariaDB **95/95** (8 PRODUCTION engine tests on MemoryStore and MariaDB), typecheck, lint, Prettier, secret scans.
- Candidate **`20261203-232216-flow-af5336d`**: rehearsal verify 35/35, worker DISABLED verified, Sally images 33/33; `worker-production` refused on rehearsal (`d6672c3`). Not deployed.
- Production (read-only `production-preflight` from the candidate): PASS — EMERGENCY_STOP v4, 1 ACTIVE user, 1 private chat, 0 groups, 0 in flight, LINE 1/300, ledger discrepancy 0. Production itself unchanged (`a8bc4eb`, worker DISABLED, doctor 29 PASS at 23:11).
- Docs: `EP05-INTERNAL-BETA.md`, `EP05-OPERATIONS-RUNBOOK.md`, `EP05-CODEX-REVIEW-HANDOVER.md`, `docs/beta/participant-notice-th.md`, `docs/beta/feedback-template-th.md`; checklist milestones A/B/C.
- Beta log (BETA-nn findings, daily checks): to be appended here once the beta starts.

Real LINE messages sent in EP05: **1** (stage 4 canary). None since.

## Session 6 — 2026-12-04 09:30–11:35 +07:00 — Independent audit NO GO; remediation AUD-001 … AUD-004 (not deployed)

- Codex independent audit (`docs/EP05-CODEX-INDEPENDENT-AUDIT.md`, 2026-12-03 23:42): **NO GO** — P1 AUD-001 (monthly budget reset by a new approval label), P1 AUD-002 (uncertain outcome did not stop the claimed batch; failures counted per tick), P1 AUD-003 (PRODUCTION not bound to the beta cohort), P2 AUD-004 (monitoring needs manual polling). Candidate `af5336d` withdrawn (never deployed). Report committed unchanged.
- Reproduced first: the auditor's `.qa/ep05-audit/uncertain-batch.test.ts` passes 3/3 on the current code (unsafe behaviour confirmed); later re-run on an isolated `git worktree` of `af5336d` with its own `npm ci`.
- Remediation **`a59e555`** (pushed):
  - AUD-001: budget checked against the label-independent quota-month ledger (committed + reserved) under its row lock; canary, uncertain and monitor-alert sends count; lower budget never adds capacity.
  - AUD-002: first DELIVERY_UNCERTAIN → audited EMERGENCY_STOP at once, rest of the batch released (retry keys kept); durable breakers from delivery rows (uncertain since the last resume; ≥ 3 FAILED / 60 min) at tick start, after each outcome, tick end; retryable unknown outcomes back off the batch.
  - AUD-003: `notification_cohort_members` (owner-approved, default deny, max 5 per approval label, audited, Owner Console card); membership rechecked under its row lock inside the send transaction.
  - AUD-004: FLOW monitor (`flow-admin monitor`, `scripts/flow-monitor.ps1`, `flow-monitor-report.mjs`, `flow-monitor-task.ps1`): checks + deduplicated incidents in the database, CRITICAL contained by an audited EMERGENCY_STOP (never resumed), Owner Console card, `ALERTS.log` + Windows event, optional owner LINE alert (disabled). Task **not registered** (needs `Approve FLOW monitor task`).
  - Migration `20261204090000_ep05_beta_safety` (additive: 3 tables, 1 index; inserts nothing).
- Defect found during the MariaDB run and fixed before commit: the cohort row was first locked after the send transaction's first consistent read → MariaDB ER_CHECKREAD (1020) on a concurrent removal. Now locked with the other authorization rows. (The first full DB run looked hung: a failing test left its second connection pool open; pools are now closed in an `after` hook.)
- Gates: unit shared 105, design-system 14, API **262**, worker 12, web 64, scripts **12**; MariaDB **140/140**; typecheck, lint, Prettier, build, secret scans PASS. Before/after: original reproduction 3/3 on `af5336d` → 0/3; safe reproduction 0/4 on `af5336d` → 4/4 (`docs/evidence/ep05-codex-audit/`).
- Candidate **`20261204-111547-flow-a59e555`**: rehearsal guarded migration 4 → 5 (pre-migration backup), verify 35/35, worker DISABLED 9/9, worker process killed → PM2 restart (still DISABLED), `worker-production` refused on rehearsal, new routes 401/403 without session, monitor run on rehearsal (no agent dependency, no false containment), rehearsal backup → verify → restore drill (29 tables, 5 migrations, 34 FKs, counts match), non-interference PASS.
- Production (read-only, 11:19): `a8bc4eb`, doctor 29 PASS, worker DISABLED r0 not persisted, EMERGENCY_STOP v4, 1 ACTIVE user, 1 ACCEPTED delivery, LINE 1/300, 4 migrations (new one pending, not applied), Rich Menu V4 default, monitor task not registered. **Nothing changed in production.**
- Docs: `EP05-INDEPENDENT-AUDIT-REMEDIATION.md`, `EP05-CODEX-REAUDIT-HANDOVER.md`, revised runbook and beta plan.
- Next: independent re-audit. No owner deployment approval is requested before it.

Real LINE messages sent in EP05: **1** (stage 4 canary). None since.

## Session 6 (continued) — 2026-12-04 12:01–12:35 +07:00 — Re-audit CONDITIONAL GO; beta release deployed, monitor and worker persistence active

- Codex targeted re-audit (`docs/EP05-CODEX-INDEPENDENT-REAUDIT.md`, 12:01): **CONDITIONAL GO**. AUD-001 and AUD-003 closed; AUD-002 and AUD-004 partially resolved with new P2 **REAUD-001** (automatic stop + audit not atomic) and **REAUD-002** (optional monitor LINE alert cap/delivery tracking). Report committed unchanged (`018ee34`).
- Owner approvals: "Approve beta release deploy", "Approve FLOW monitor task", "Approve worker persistence". Not approved / not done: production sending, monitor LINE alerts, group sending, participant enrolment.
- Deployed the re-audited candidate `20261204-111547-flow-a59e555` unchanged (digests = manifest = re-audit). Fresh backup verified + restore drill; worker stopped; guarded migration applied `20261204090000_ep05_beta_safety` (5 migrations, 29 tables, 34 FKs, data preserved, cohort/monitor tables empty); verify 33/33; promoted; persist (first refused by its gate because of my own `flow-reh-*` rehearsal processes → rehearsal stopped, re-run PASS); worker DISABLED 9/9. Public checks: health, 401 boundaries incl. new routes, webhook 401/401/200/403, Sally 33/33, Flex 144/144.
- Monitor task registered (SYSTEM, 5 min, PT4M, IgnoreNew, no owner alerts). First scheduled cycle 12:21:17: result 0, INFO, 15 checks, nothing contained; Admin Center data not stale, 0 incidents.
- Worker persistence: dump backed up; only `flow-worker` (DISABLED, no secrets) added; 25 other saved apps identical. Worker-only crash recovery verified (restarted DISABLED; control still EMERGENCY_STOP). No reboot performed.
- Final: doctor 30 PASS; EMERGENCY_STOP v4; LINE 1/300; deliveries {ACCEPTED: 1}; Rich Menu V4 unchanged; non-interference: only the stopped FLOW rehearsal ports differ.
- Status: **PRODUCTION TECHNICALLY READY FOR CONTROLLED INTERNAL BETA — AWAITING COHORT ENROLLMENT, RISK ACCEPTANCE AND OWNER SENDING ACTIVATION.** Handover: `docs/EP05-BETA-ACTIVATION.md`.

Real LINE messages sent in EP05: **1** (stage 4 canary). None since.
