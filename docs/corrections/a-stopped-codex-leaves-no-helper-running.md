# A stopped Codex leaves none of its helpers running, also after a normal stop

Codex's plugin sync runs git against GitHub (`git ls-remote`, then a fetch of
the plugin list) at every start, and Codex does not stop it when it exits. On
Linux and macOS git does not hold Codex's pipes, so a normal stop returned while
git still ran, now a child of the system. When GitHub was slow, the packaged
Codex check found the three git processes still running 15 seconds later and
failed release safety. FLUJO's own model list, allowance read and update check
stop Codex the same way and left the same git behind.

FLUJO starts Codex as the leader of its own process group on POSIX. Once Codex
has exited, `endProcessGroup` ends whatever is left in that group and waits
until it is empty; Codex's `close` (and so `stop()` and `settle()`) waits for
it. The check's own client stops Codex the same way, and names each leftover
with its state, parent and command line. Windows has no process groups: there
git holds Codex's pipes, so the stop waits for it.

Enforced by:
- `__tests__/model/codexAppServerProcess.test.ts`
- `__tests__/process/killProcessTree.test.ts`
- `__tests__/model/codexStandIn.test.ts`
- `scripts/packaged-codex-acceptance.test.mjs`
