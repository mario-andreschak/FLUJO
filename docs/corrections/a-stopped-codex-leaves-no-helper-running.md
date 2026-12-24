# A stopped Codex is stopped at once, and what it left running ends behind it

With its plugins on, Codex runs git against GitHub at every start (`git
ls-remote`, then a fetch of the plugin list) and does not stop it when it exits.
On Linux and macOS git outlived Codex: when GitHub was slow, the packaged Codex
check found three git processes 15 seconds later and failed release safety. On
Windows git holds Codex's output open, so an API-key turn never finished while
GitHub did not answer.

FLUJO uses no Codex plugins, so the Codex home it prepares switches them off,
and the update check, which has its own home, switches them off itself.

Any other helper Codex leaves used to hold up everything: on Windows a stop took
61 seconds and the helper still ran afterwards (#1996). Codex now counts as ended
once it exited and FLUJO read what it had written (`ended`). The person waits for
no more than that, and after pressing Stop not even for that. `close` still means
that everything is gone, for the code that needs the proof or removes a folder
Codex used. What was left running is ended behind it:

- On Linux and macOS the Codex app-server leads its own process group, and
  `endProcessGroup` ends what is left there.
- On Windows `endWindowsOrphans` ends the programs Codex started while it ran,
  each with everything it started. The start time keeps programs apart that got
  the same number later. A program whose own starter had also ended before Codex
  cannot be told from other people's programs and is left alone.

The packaged check starts Codex with the same features off, only stops Codex
itself, and names whatever is still running afterwards.

Enforced by:
- `__tests__/model/codexStandIn.test.ts`
- `__tests__/model/codexRuntimeUpdate.test.ts`
- `__tests__/model/codexAppServerProcess.test.ts`
- `__tests__/process/killProcessTree.test.ts`
- `__tests__/process/windowsPrograms.test.ts`
- `__tests__/model/codexAppServerThread.test.ts` (a stopped turn ends at once)
- `__tests__/model/codexAdapter.test.ts` (the files of a stopped run)
- `scripts/packaged-codex-acceptance.test.mjs`
