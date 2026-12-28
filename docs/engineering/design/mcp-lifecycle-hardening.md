# MCP / Bash runtime lifecycle hardening (issue #413)

FLUJO's runtime used to grow monotonically: MCP servers were forked at startup and
never closed, their descendants outlived them, Bash sessions outlived the run that
started them, and every conversation a process ever touched stayed in memory. This
document describes the primitives that bound each of those.

## 1. Process-wide MCP lifecycle coordinator

`src/backend/services/mcp/lifecycleCoordinator.ts` owns one global registry of
runtime records keyed by workspace + server name (a server name is only unique
within a workspace, #406). A record carries state (`cold` / `starting` / `warm` /
`stopping` / `error`), generation, config fingerprint, the shared connect and
teardown promises, retry/failure counters, lease and pin counts, and timestamps.

Two chokepoints:

- `beginConnect(server, attempt)` — folds concurrent callers onto ONE attempt and
  awaits any pending teardown first. This replaces `MCPService.inFlightConnects`
  as the authority: that map was *instance*-local, so two Next.js module
  instances could each believe they were the only connector and fork two child
  trees for one config.
- `beginTeardown(server, reason, close)` — one idempotent, awaitable teardown used
  for handshake failure, fatal transport error, reconnect replacement,
  disable/delete and shutdown. Overlapping "close it" requests fold onto the same
  promise instead of racing into a double close.

## 2. Descendant-aware, verified teardown

`killProcessTreeAndWait()` (`src/utils/process/killProcessTree.ts`) is the awaitable
counterpart of `killProcessTree()`: tree kill (`taskkill /T /F` on Windows,
`SIGTERM` to the process group on POSIX), wait, `SIGKILL` on POSIX, wait, then report
`{ exited, forced, durationMs, pid }`. The MCP SDK starts its servers without a
group of their own, so for them it gets a `ProcessTree` (`bin/process-tree.mjs`,
shared with the launcher): it follows the wrapper, the real server behind it and
what that one opened, also when a program in between has already ended. All
servers share one look at the running programs, and a program that cannot be
looked at just now counts as still running.
A server that ends by itself after its input is closed keeps what it put in a
group of its own, such as the browser window of a login page. A server that has
to be ended by force takes that browser with it when the tool started it, as on
Windows, so work not saved in that browser is lost.

`safelyCloseClient()` keeps the graceful path first (close stdin, wait), then
escalates through the tree killer instead of `child.kill()` (`endStdioServer()` in
`src/backend/services/mcp/stdioProcess.ts`). The SDK's own close, for example
after a failed connect, takes the same way. Most stdio servers
run behind a shell / `npx` wrapper, so signalling only the immediate child left
the real server and anything it spawned running as orphans. The function now
returns a `SafeCloseResult` so teardown is verifiable rather than assumed.

`MCPService.disconnectAll(reason)` tears down every live connection at the same
time, clearing retry timers first so a pending retry cannot re-fork a server mid-shutdown.
`shutdownBackendServices()` in `src/backend/init.ts` runs it for every workspace and
is armed on `SIGINT`/`SIGTERM`/`SIGHUP` with a 20s cap. A tool server
that still runs then is ended with everything it started before FLUJO exits.

Windows ends all programs of a console window about five seconds after somebody closes
it. There FLUJO only saves what is not saved yet (`closeWithItsWindow()` in `init.ts`),
and its launcher ends every tool with all it started, without a polite wait. The same
holds when somebody presses Ctrl+C first and closes the window while FLUJO is closing:
the launcher ends the tools whenever the server did not end with 0.

A FLUJO that crashes or is killed can end nothing itself. So everything it starts
inherits a mark in its environment (`FLUJO_COMMAND`), and its launcher ends what
carries the mark as soon as the server went without being asked
(`bin/end-programs.mjs`). When the launcher is gone too, the next start does it
before any chat goes on: a note in `running/` of the data folder says which mark
belongs to which FLUJO (`src/backend/ownPrograms.ts`), and its port, so a second
start finds a FLUJO that is open to the network too. A second FLUJO has a mark of
its own and is never touched. What stands apart on purpose stays: on Windows a
program with a window of its own, such as the person's browser, on Mac and Linux
one in a process group of its own.

Cleanup of a sandbox and its authority never blocks the event loop (#1423). When a
server stops by itself, the MCP SDK reports it synchronously, so its cleanup
(container removal, control folder, bundled workload token files) starts in the
background and its token is refused at once. A new launch of the same server
waits for that cleanup (up to 30 seconds for the token files, then it goes on,
because the old token is already refused) and retries one that failed, so a
failure heals on the next launch. `shutdownBackendServices()` finishes every
cleanup still running, and retries failed ones, before the process exits.

If FLUJO itself crashes, no cleanup can run, and the stopped container keeps the
server's name. The next start of that server removes such a stopped leftover and
its control folder (the container carries the folder name in the
`co.flujo.mcp-control` label). It removes without `--force`, so Docker refuses a
container that is still running, and a live owner's sandbox is never touched.
A start refused because another container holds the name removes its own control
folder. `__tests__/mcp/sandboxShutdownPaths.test.ts` drives normal exit, Ctrl+C,
a crashed server, a crashed FLUJO process and a restart through these paths with
real processes.

### Stdio runtime-home isolation is opt-in

Ordinary stdio MCP servers use the host home and configured environment by default.
Each server can opt into a private per-workspace home under
`userdata/mcp-runtime/` with its own Runtime home setting. Isolation redirects conventional home, configuration,
cache and temporary-directory variables, so it can prevent an MCP server from
discovering credentials and tools stored in the host profile. It can also make a
server appear newly installed or signed out, which is why it is not the default.

The server's own Runtime home setting decides: isolated or host home. There is
no process-wide switch and no workspace-wide switch. A workspace that used the
old workspace-wide switch gets `isolated` written into its stdio servers the
first time it is used.

Changing a server's setting takes effect when that stdio server is
next connected. The bundled Bash server is deliberately exempt: it remains
attached to the live host account because it is FLUJO's host-terminal boundary.

### Coordinated sibling change

The separate `mcp-vscode-mcpapp` repository owns its own CLI/runtime teardown
(`shutdownOnce(reason)` in `src/cli.ts`, awaitable OpenVSCode teardown,
tree-aware termination in `src/core/process.ts` and `src/core/terminal.ts`). It is
not a FLUJO submodule, so it ships as a separate change; FLUJO owns the client
boundary and the end-to-end assertions.

## 3. Run-owned Bash sessions

`src/backend/services/mcp/ownerScope.ts` derives ONE canonical owner key per run:
`run:<runId>`, falling back to `conversation:<conversationId>` only where no
distinct run id exists. It is used by `ModelHandler`, the Codex adapter and the
Claude subscription adapter, which previously disagreed (two passed no owner at
all), so a single run's sessions could land under three different owners and none
of them were releasable.

In the Bash server (`mcp-servers/bash/src/tools.ts`):

- `releaseOwnerScope(scope)` atomically removes and tree-kills every
  **non-detached** background and PTY session of a scope. It is exposed as the
  `release_owner` tool (scope is host-derived from `_meta.flujo.ownerScope`, never
  a tool argument, so a caller can only release its own sessions) and FLUJO calls
  it from the run's terminal path.
- `detached: true` (alias `persistAfterRun`) is the explicit opt-in for surviving
  a run. Cancelling `wait` still does not kill a session — that documented rule is
  unchanged.
- Caps: the existing per-owner limit, plus a **host-wide** live cap across
  background and PTY sessions (`FLUJO_BASH_MAX_LIVE_SESSIONS`, default 50). A
  per-owner cap alone could not bound a machine running many concurrent flows.
- Expiry: idle timeout (`FLUJO_BASH_SESSION_IDLE_MS`, default 1h) and an absolute
  lifetime ceiling (`FLUJO_BASH_SESSION_MAX_LIFETIME_MS`, default 12h), enforced by
  an unref'd 60s sweep. Detached sessions are exempt from idle expiry but NOT from
  the lifetime ceiling.
- The server entrypoint now shuts down on stdin `end`/`close` and MCP session
  close as well as signals. stdio EOF is the convention a host uses to ask for
  shutdown, and a host that then dies never sends a signal at all — without an EOF
  path the Bash server outlived its own host.

## 4. Lease-based lazy MCP pool

`src/backend/services/mcp/mcpLeasePool.ts` replaces "connect everything at
startup" with acquire-on-use:

- `acquireLease(backend, server)` connects a cold server on demand and returns a
  lease whose `release()` is idempotent (always call it in `finally`).
- `lease.isStale()` reports a config-generation replacement, so a holder can never
  keep using a client that is being torn down.
- `pinServer(server, pin)` / `unpinServer` model demand that outlives one call:
  the always-on setting and scheduler `mcp-event` triggers.
- `holdServers(names, holder)` / `withServersHeld()` pin servers under a fresh
  name for as long as some work uses them, and restart their idle clock on
  release. A model turn holds every server its tools come from (an agent CLI
  such as Claude or Codex keeps its tools for the whole turn and cannot
  re-list them), a request through `/mcp-proxy/<server>` holds its server,
  and an MCP App's HTTP request or open WebSocket through the runtime broker
  holds the App's server.
- Every request FLUJO sends to a server restarts its idle clock
  (`runtimeActivity.ts`): listing tools, reading resources and skills, and
  polling a remote task count as use. Pings and notifications do not.

`MCPService.callTool()` holds a lease for the whole call, so an in-flight tool call
can never have its server closed underneath it.

### Closing unused servers

`idleToolServerSweep.ts` runs once a minute from startup (armed in
`src/backend/init.ts`, never in worker mode) over every workspace that has a
running server (#1776):

1. It closes each warm server with no lease, no pin or hold, and no request
   for 10 minutes. A workspace that saved another idle time in an earlier
   version (5, 30 or 60 minutes, or never) keeps it until somebody chooses
   **Let FLUJO decide** in **Settings → Running and limits**.
2. While more servers run across all workspaces than the machine's limit (one
   per 2 GiB of memory, between 2 and 16), it closes the least recently used
   idle one, never one used within the last minute. A workspace set to never
   is left out of this too.

Neither step warms a cold server. A close is skipped when the server is in use
again by the time it would begin: `disconnectServer(name, { onlyIf })` asks
right before the teardown starts, and a lease waits for a teardown already
under way and then connects afresh, so a call never gets a connection that is
being closed. A closed server starts again on its next use (`callTool`,
`listServerTools`, `connectServer`), so no setting needs a restart of FLUJO to
recover from. Stateful servers lose their state when closed; mark them
always-on to keep them.

A server that is not running because it was closed this way, or has not
started yet, is no failure: its status is `disconnected` with "Not running. It
starts when it is next used." (`serverStatus.ts`), its row on the page Apps says
"Starts when used", and the setup of a chat and the step editor still offer it
(`serverIsUsable` in `src/shared/config/mcpIdleClose.ts`); listing its tools
starts it. A server that stopped by itself keeps its runtime warm and one that
failed to start is in `error`, so both still show their error.

The built-in Bash server sends `notifications/io.flujo/busy` with `{ busy }`
whenever background commands or terminals start running or none is left
(`serverBusy.ts` on FLUJO's side). A busy server is pinned until it reports
otherwise or its connection goes, so a detached dev server started by an agent
is not killed for being idle. Any server may send this notice. `startEnabledServers()` supports
lazy start, which discovers configuration without warming anything except always-on
servers. It is **off**: eager startup may only be retired once every consumer
acquires a lease before use. A workspace that switched it on in an earlier version
keeps it until somebody chooses **Let FLUJO decide**. Always-on is set per server
under **Settings → Running and limits → Apps that stay ready**.
A workspace other than the default one starts lazily at boot whatever the setting
says, and starts like the default one the first time a person opens it
(`workspaceToolServerStart.ts`, see [Workspaces](../../features/workspaces.md)).

## 5. Bounded conversation state

`src/backend/execution/flow/conversationStateCache.ts` keeps
`FlowExecutor.conversationStates` as the single live registry (dozens of call sites
read it directly) and adds the bookkeeping around it:

- A conversation becomes evictable only via `markTerminal()`, which **persists
  first**. If persistence fails the entry stays non-evictable, so a storage fault
  can never trade bounded memory for a lost transcript.
- Running / awaiting-approval / paused-debug / recovery-owned states are never
  candidates, and every eviction re-validates the live state first.
- Bounds: TTL (30 min), entry count (200) and an approximate byte budget
  (64 MiB), with LRU eviction among terminal entries only. These are fixed
  defaults; only tests can change them.
- `coalesceLoad()` collapses concurrent durable loads of one conversation id, so
  several control routes missing at the same instant perform one storage read, log
  replay and dangling-tool repair rather than N racing ones.

Eviction is invisible to callers: `loadConversationState()` transparently reloads
from the durable snapshot (log replay, recovery reconciliation, tool repair, cache
adoption).

## 6. Diagnostics

All three subsystems expose bounded, payload-free snapshots:

- `getLifecycleDiagnostics()` and `getPoolDiagnostics()` — runtime states,
  generations, lease/pin counts, idle duration, connect/handshake failures,
  forced kills, teardown latency, idle closures, capacity evictions and limits.
- `bashSessionDiagnostics()` — sessions by owner/type/state/detached, with age and
  idle time. Never includes command output.
- `getConversationCacheDiagnostics()` — entries, estimated bytes, hits, misses,
  evictions, reloads, coalesced loads, persist failures.

None of these record process output or provider payloads, and all retention is
bounded by the caps above.
