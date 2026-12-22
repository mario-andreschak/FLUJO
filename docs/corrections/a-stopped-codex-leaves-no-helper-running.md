# A stopped Codex leaves none of its helpers running, also after a normal stop

With its plugins on, Codex runs git against GitHub at every start (`git
ls-remote`, then a fetch of the plugin list) and does not stop it when it exits.
On Linux and macOS git outlived Codex: when GitHub was slow, the packaged Codex
check found three git processes 15 seconds later and failed release safety. On
Windows git holds Codex's output open, so an API-key turn never finished while
GitHub did not answer.

FLUJO uses no Codex plugins, so the Codex home it prepares switches them off,
and the update check, which has its own home, switches them off itself. For any
other helper Codex may leave, FLUJO starts the Codex app-server as the leader of
its own process group on Linux and macOS and `endProcessGroup` ends what is left
there before Codex counts as closed.

The packaged check starts Codex with the same features off, only stops Codex
itself, and names whatever is still running afterwards.

Enforced by:
- `__tests__/model/codexStandIn.test.ts`
- `__tests__/model/codexRuntimeUpdate.test.ts`
- `__tests__/model/codexAppServerProcess.test.ts`
- `__tests__/process/killProcessTree.test.ts`
- `scripts/packaged-codex-acceptance.test.mjs`
