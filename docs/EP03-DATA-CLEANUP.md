# EP03 Phase A — synthetic EP02 data cleanup (development database)

_Executed 2026-11-29 on DESKTOP-SBHSUSC. Owner approval given in session for manifest
`b99b3edfac39` ("Approve quarantine") after a reviewed dry run._

## 1. Target and boundaries

| Item          | Value                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Database      | `pdabliss_flow_dev` (loopback, re-checked with `SELECT DATABASE()` before every run)                                               |
| Account used  | least-privilege runtime account (SELECT/INSERT/UPDATE/DELETE on the dev database only); credentials never printed                  |
| Never touched | `pdabliss_flow` (production), any other PDA BLISS / S2 database, schema, migrations, users, credentials, environment files         |
| Outbound LINE | disabled throughout (no worker running; no push client existed in the codebase until later in EP03 and only in the worker runtime) |
| Tool          | `scripts/ep03-cleanup.mjs` — dry run by default (executes in a transaction and rolls back); `--execute --confirm=<manifest hash>`  |

## 2. Backup (A1)

| Item         | Value                                                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| File         | `%USERPROFILE%\.pdabliss\flow\backups\pdabliss_flow_dev-ep03-precleanup-20261129-184950.sql` (outside Git)                       |
| Method       | `mariadb-dump --single-transaction --skip-lock-tables --no-tablespaces --hex-blob` (consistent snapshot)                         |
| Credentials  | temporary option file with an owner-only ACL, deleted after the dump (never on the command line)                                 |
| Size         | 169,956 bytes                                                                                                                    |
| SHA-256      | `ac190d5f7ecc8ec8baa4bbf91dad1772ae2a3f89f0cefd6afd0d4e6e08795922` (also in the adjacent `.sha256` file)                         |
| Verification | readable; all 21 tables present (incl. `_prisma_migrations`); dump completed marker present; known series and owner rows present |
| Permissions  | backup folder and files: inheritance removed, FullControl for the workstation user only                                          |

The dump contains personal data (LINE identity of the owner, session hashes) and must stay
in the protected folder. It was **not** restored to test it (restoring over the active
database is prohibited).

**Restoration procedure (only with owner approval, e.g. to undo the cleanup):** stop the
FLOW API and worker; verify the checksum (`Get-FileHash -Algorithm SHA256`); restore with the
migration account into `pdabliss_flow_dev` using an option file
(`mariadb.exe --defaults-extra-file=<file> pdabliss_flow_dev < <dump>`); then run
`node scripts/db.mjs status dev` and `node scripts/db.mjs deploy dev` (re-applies the EP03
migration, which is additive). Note the dump pre-dates the EP03 tables.

## 3. Read-only inventory (A2)

Every appointment in the development database was synthetic (owner-created test data).
Records were identified by exact ids and relationships, never by name patterns.

| Synthetic record                            | Kind                        | Rows                                 |
| ------------------------------------------- | --------------------------- | ------------------------------------ |
| ทดสอบ Sally EP02                            | one-off (personal)          | 1 appointment, 2 rules (both past)   |
| ประชุมทีม Test01                              | one-off (กลุ่มงานทดสอบ)       | 1 appointment, 4 rules               |
| ประชุมประจำสัปดาห์ Test02 (after FUTURE split) | weekly series, ACTIVE       | 51 occurrences, 102 rules            |
| ประชุมประจำสัปดาห์ Test02 (before split)       | weekly series, ENDED        | 2 occurrences (1 exception), 4 rules |
| ค่าอินเทอร์เน็ต Test03                          | monthly bill series         | 24 occurrences (2 paid), 48 rules    |
| ค่าใช้จ่ายสิ้นเดือน Test04                        | month-end bill series       | 23 occurrences, 46 rules             |
| Private test05                              | one-off (personal, private) | 1 appointment, 2 rules               |
| กลุ่มงานทดสอบ                                 | FAMILY workspace            | contains only the records above      |
| Invitation to กลุ่มงานทดสอบ                   | ACTIVE (expired 2026-11-28) | 1                                    |

Current count before cleanup: **203 future SCHEDULED reminder rules** (206 SCHEDULED in
total; the EP03 handover recorded 204 — one became past with time). All targeted the
owner's private Sally chat (one destination, FULL content). Preserved data: 1 OWNER user,
1 LINE identity, 5 sessions, personal workspace + membership, private chat destination,
14 audit entries, 5 idempotency records, 2 migrations.

## 4. Dry run (A4) — manifest `b99b3edfac39`

Strategy: **quarantine, not deletion** (deletion would cascade appointment history and break
audit context). Expected and observed counts (identical):

| Change                                  | Count |
| --------------------------------------- | ----- |
| appointments → CANCELLED (version + 1)  | 103   |
| reminder rules → CANCELLED              | 208   |
| series → CANCELLED (no regeneration)    | 4     |
| invitation → REVOKED                    | 1     |
| workspace กลุ่มงานทดสอบ → ARCHIVED        | 1     |
| audit entry `ep03.synthetic_quarantine` | 1     |
| rows deleted                            | 0     |

Post-conditions checked inside the transaction: synthetic eligible rules 206 → 0, active
synthetic series 3 → 0, redeemable invitations 1 → 0, OWNER active = 1, personal workspace
active = 1, unrelated appointments unchanged (0), no table lost rows. The dry run rolled
back.

## 5. Execution (A5) and verification (A6)

Executed with `--execute --confirm=b99b3edfac39` after owner approval: committed with the
same counts. `node scripts/ep03-cleanup.mjs --verify` (read-only) afterwards and again by
the EP03 verifier (gate V13):

- synthetic SCHEDULED rules: **0**; active synthetic series: **0**; redeemable synthetic
  invitations: **0**;
- OWNER active: **1**; owner personal workspace active: **1**; migration history: 2 EP02
  migrations intact (+ the additive EP03 migration applied afterwards);
- audit evidence preserved (14 → 15 rows, the new one records the quarantine);
- LINE consumption: no message was sent (no outbound capability was running).

### 5a. Defect found at closure — timestamps written +7 h

The cleanup script used the raw MariaDB driver, which by default converts JavaScript dates with
the workstation's local offset. The timestamps it wrote (`cancelledAt`, `updatedAt`,
`calculatedAt`, `revokedAt`, `archivedAt` and the `ep03.synthetic_quarantine` audit row's
`createdAt`) are therefore stored as 18:54 instead of 11:54 UTC. Counts, states and every other
row are unaffected; the application itself (Prisma) writes correct UTC. The script now sets
`timezone: 'Z'`. The audit row was deliberately **not** rewritten (audit records are
append-only); this note is the correction record.

### 5b. EP03 session test data (closure, 29 Nov 2026)

Exact manifest of synthetic EP03 records in `pdabliss_flow_dev`: one appointment, "EP03 ทดสอบ
Sally" (created 20:53:12, cancelled by the owner 20:58:02), 3 reminder rules (all CANCELLED),
1 delivery (ACCEPTED — kept as evidence). Future eligible reminders: **0**; pending / retryable
deliveries: **0**. No change was needed or made. Delivery control was left in EMERGENCY_STOP.

## 6. Defence in depth

The EP03 migration seeds `notification_control.quarantineBefore = 2026-11-29 19:00
Asia/Bangkok`. The worker never delivers an appointment (or an occurrence of a series)
created before that instant (`synthetic-quarantine`), so even a restored backup could not
send EP02 test reminders. Production (EP05) starts with an empty database.
