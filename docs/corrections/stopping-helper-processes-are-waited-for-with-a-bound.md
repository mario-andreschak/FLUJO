# Waiting for a stopping helper process ends by itself

A conversation's teardown awaited the Claude or Codex child's `exit` and
`close` promises with no limit (#1675). On Linux and macOS, a leftover helper
the child started (a shell command, a tool server) keeps the output pipes open
after the child exits, so `close` never arrives and the conversation stays
blocked until FLUJO restarts. Five more call sites had the same wait.

Both owned-process registrations now offer `settle()`, built on
`settleChildProcess`. It waits while the child shows progress (output on
stderr, its exit). Once the child has been quiet for five times as long as it
took to start on this machine, and never less than 15 seconds, it ends the
process tree, closes this side of the pipes and waits once more. Then it gives
up with an error. Every step is logged. A child that exited cleanly keeps its
real exit code, so its reservation is released and the next turn runs. Codex's
own `stop()` ends in the same step instead of throwing. On Windows an exited
child's process number may already belong to another program, so this step only
closes its pipes there.

A child that had to be killed, or that still never closes, keeps its
reservation held on purpose: its effects are unknown. The turn still ends
instead of hanging.

The Persona heartbeat had the same flaw: a lease renewal that never answered
blocked `stop()` forever. A renewal or heartbeat round that outlives the
lease's own lifetime now counts as a lost lease, so the dispatch ends as
`LEASE_LOST` and the Persona takes its next dispatch.

Enforced by:
- `flujo/no-unbounded-child-wait`
- `__tests__/flow/nativeOriginalHost.test.ts`

Verified by:
- `__tests__/enduringAgents/personaDispatcher.test.ts` (the lease renewal that never answers)
