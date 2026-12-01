# EP05 — Shared PM2 daemon investigation (S2A-SERVER)

Session 3, 2026-12-01 18:45–19:10 +07:00, Claude Code Local in an elevated native Windows
PowerShell 5.1 session. **Read-only.** The investigation did not stop, restart or signal any
process, did not run `pm2 kill/update/resurrect/save/restart/delete`, did not modify `pm2.pid`,
`dump.pm2`, `PM2_HOME`, pipe ACLs, scheduled tasks or Run keys, and did not start a daemon. The
only PM2 CLI calls were `pm2 list`/`jlist` from the elevated shell. Before and after every probe
the daemon set stayed `{2228, 32820}` and `pm2.pid` stayed `32820`.

## 1. Findings

| Item                                    | PID 2228                                                                                                             | PID 32820                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Command line                            | `"C:\Program Files\nodejs\node.exe" "C:\Users\This PC\AppData\Roaming\npm\node_modules\pm2\lib\Daemon.js"`           | identical                                                             |
| Account / session                       | **NT AUTHORITY\SYSTEM**, session 0                                                                                   | **S2A-SERVER\This PC**, interactive session 2                         |
| Token                                   | elevation type 1 (SYSTEM, no split token)                                                                            | elevation type **3 = limited (non-elevated)**                         |
| Created                                 | 2026-11-15 18:39:09 (36 s after the SYSTEM boot task `\PM2 Auto Resurrect Boot` ran at 18:38:33)                     | 2026-11-22 23:11:45 (parent 15644, no longer running)                 |
| Children                                | the 22 online applications (ProcessContainerFork), incl. the 2026-12-01 11:20 respawn of `pdabliss-property-backend` | **none**                                                              |
| Serves `\\.\pipe\rpc.sock` / `pub.sock` | **yes** — `GetNamedPipeServerProcessId` = 2228 on 6 of 6 probes                                                      | **no**                                                                |
| `pm2.log` start banner                  | yes (`2026-11-15T18:39:10 New PM2 Daemon started`)                                                                   | **none** (no banner, no error)                                        |
| Network endpoints                       | none                                                                                                                 | none                                                                  |
| CPU over 10 s                           | +0.016 s                                                                                                             | +0.000 s (70 s in 9 days)                                             |
| `pm2.pid`                               | —                                                                                                                    | `C:\Users\This PC\.pm2\pm2.pid` = 32820 (written 2026-11-22 23:11:46) |

Supporting facts:

- **PM2 on Windows ignores `PM2_HOME` for its sockets.** `pm2\paths.js` (7.0.4) hard-codes
  `\\.\pipe\rpc.sock`, `\\.\pipe\pub.sock`, `\\.\pipe\interactor.sock` ("@todo instead of static
  unique rpc/pub file custom with PM2_HOME or UID"). Every PM2 daemon on the machine, of any
  account and any home, competes for the same two pipe names.
- **Pipe DACL** (read through a `READ_CONTROL` handle): `O:SY D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;WD)(A;;FR;;;AN)`
  — full access only for SYSTEM and Administrators; Everyone/Anonymous read-only. UAC is on
  (`EnableLUA=1`), so a non-elevated process of `This PC` cannot open the pipes for writing.
- **PM2 client behaviour** (`lib\Client.js`): if the RPC pipe cannot be connected, the CLI decides
  that no daemon exists and spawns `Daemon.js` as the caller. **Daemon behaviour** (`lib\Daemon.js`):
  it writes `pm2.pid` _before_ binding; the "New PM2 Daemon started" banner is printed only after
  both pipes bind. **pm2-axon** (`modules\pm2-axon\lib\sockets\sock.js`): a bind that fails with
  `EADDRINUSE` probes the existing server; when that probe also fails it does nothing further — no
  retry, no log.
- The project tree already contains `pm2.pid.before-ep52` (2026-10-15) and
  `pm2.pid.before-ep-a4-1-cleanup` (2026-10-18): the same overwrite happened in earlier episodes.

## 2. Conclusion

**PID 32820 is an inert orphan daemon.** On 2026-11-22 23:11 a non-elevated `pm2` command in the
interactive session could not open the SYSTEM-owned pipes, spawned a daemon as `This PC`; that
daemon overwrote `pm2.pid`, failed to bind either pipe (they already belong to 2228), and has
idled ever since. It has never been reachable by any PM2 client, so it cannot have received a
start, save or any other command; it supervises nothing.

**PID 2228 is the one and only shared daemon.** It was resurrected at boot by the SYSTEM task from
`C:\Users\This PC\.pm2\dump.pm2` (`C:\Scripts\pm2-resurrect.ps1` pins that `PM2_HOME`), it owns
both pipes, and it supervises all 22 online applications. Consequence: **every PM2 application on
this server — and FLOW too, once started — runs as NT AUTHORITY\SYSTEM** (the EP05 journal's
earlier note "daemon runs as the interactive user" was wrong and is corrected; this matches the
open finding F10 of pdabliss_core EP48.7).

### Routing

- From an **elevated** shell, every PM2 call reaches 2228: a pipe client is connected to one of
  the existing server instances, and all of them belong to 2228. 32820 holds none and cannot add
  one: its limited token has no write/create right on the pipe (DACL above), and a PM2 daemon
  binds with libuv's first-instance semantics, which fail while the pipe exists — that is why
  32820 never bound and why any later daemon would fail the same way. Verified with
  `GetNamedPipeServerProcessId`, not inferred from `pm2 list` output; the guard re-verifies it
  around every call.
- From a **non-elevated** shell, no PM2 call reaches any daemon; it spawns another orphan and
  overwrites `pm2.pid` again. This is the real hazard, not mis-routing to 32820.
- `pm2.pid` is **not used by the PM2 CLI for routing** (only by the daemon itself and `--no-daemon`).
  It _is_ used by other tooling on this server: `D:\S2A_PROJECT\hr-line-bot\scripts\deploy-production.ps1`
  requires `pm2.pid` to name a live `node` process and compares it before/after. Today that guard
  validates the orphan, not the real daemon.

### Can FLOW be supervised safely without resolving the duplicate daemon?

**Yes, under enforced conditions** (implemented in `scripts/flow-lib.ps1`, used by
`flow-deploy.ps1`, `flow-rollback.ps1` and `flow-doctor.ps1`):

1. Exact executable `C:\Users\This PC\AppData\Roaming\npm\pm2.cmd`, `PM2_HOME` pinned to
   `C:\Users\This PC\.pm2` (the home the SYSTEM boot task resurrects), for every call.
2. The caller must be elevated, otherwise **no pm2 command is run at all** (verified: under a
   limited token the guard returns BLOCKED and no daemon is spawned).
3. Both pipes must be served by one process that is a `pm2\lib\Daemon.js`, on repeated probes.
4. No other daemon may supervise any process (ownership would be ambiguous).
5. After every PM2 call (read or write) the serving daemon must be unchanged and no new daemon may
   have appeared; otherwise the script stops, journals `pm2-daemon FAIL` and must not be retried.
6. `pm2.pid` is never read for decisions; `persist` reads and writes the pinned `dump.pm2`.

If any condition fails, all PM2 operations are blocked and the doctor reports `pm2.daemon BLOCKED`.

### Effect of terminating 32820 (analysis only — not executed)

| Aspect          | Expected effect                                                                                                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PID 2228        | none: no parent/child relation, different account/session, no IPC (32820 never connected)                                                                                                                                                   |
| 22 applications | none: none of them is a child of 32820                                                                                                                                                                                                      |
| Named pipes     | none: served by 2228 before and after                                                                                                                                                                                                       |
| `dump.pm2`      | none. Forced termination runs no JavaScript. Even a graceful exit would not write it: `God.dumpProcessList` refuses to overwrite the dump with an empty list (`ActionMethods.js` 132–139)                                                   |
| `pm2.pid`       | forced termination leaves `32820` (now dead) in the file; a graceful exit would delete the file. Either way the hr-line-bot deploy guard would then refuse until `pm2.pid` is corrected → the proposal below corrects it in the same change |
| Automatic start | none: boot task, Run keys and scripts unchanged                                                                                                                                                                                             |

## 3. Owner approval request (consolidated) — NOT EXECUTED

**Not required for FLOW.** FLOW proceeds under the guard above. This request only removes the
orphan and restores a truthful `pm2.pid` for the benefit of other tooling.

**Evidence that 32820 is stale:** section 1 (no pipe instance, no children, no banner, limited
token that cannot open the SYSTEM pipes, no endpoints, no CPU, pipe ownership verified by the
kernel).

**Exact operation** (one elevated PowerShell, run by the agent after approval):

1. Re-verify immediately before: 32820 still has the same creation time (2026-11-22T23:11:45),
   owner `This PC`, limited token, `Daemon.js` command line, 0 children, and is **not** the pipe
   server; 2228 still serves both pipes. Abort on any difference.
2. Record SHA-256 of `dump.pm2`, the PM2 inventory (names, pids, status, restarts) and copy
   `pm2.pid` to `pm2.pid.before-ep05-<timestamp>`.
3. `Stop-Process -Id 32820 -Force` (TerminateProcess; no PM2 code runs in the orphan).
4. Write `2228` to `C:\Users\This PC\.pm2\pm2.pid` (ASCII, no newline — the format PM2 writes).

**Verification:** only 2228 runs `Daemon.js`; both pipes served by 2228 (3 probes each);
`pm2.pid` = 2228 and alive; `dump.pm2` SHA-256 unchanged; inventory unchanged (23 apps, 22
online, same pids and restart counts); `flow-doctor.ps1 -CompareTo <baseline>` shows no new
difference; doctor `pm2.daemon` PASS without `pm2.orphans`.

**Rollback / recovery:** the orphan held no state, so nothing needs restoring after step 3. If the
`pm2.pid` correction is unwanted, copy `pm2.pid.before-ep05-<timestamp>` back (step 4 only).

**Residual risks:**

- **Recurrence.** Any non-elevated `pm2` call will create a new orphan and overwrite `pm2.pid`
  again. Candidates on this server: the HKCU Run entries `PM2` (pm2-windows-startup
  `pm2_resurrect.cmd`) and `PM2 Auto Start` (`C:\Scripts\pm2-autostart.vbs`), which run without
  elevation at interactive logon, and any non-elevated terminal. (Logon recurrence is plausible
  but not proven: the current logon of 2026-11-16 left no orphan.) The root-cause fix — e.g.
  removing those two Run entries because the SYSTEM boot task already resurrects — is a separate
  shared-infrastructure decision and is **not** part of this request.
- PM2 applications run as SYSTEM (pdabliss_core F10); unchanged by this request.
- `pdabliss-property-backend` restarts (74 → 76 since 2026-11-30) are outside EP05 and untouched.
