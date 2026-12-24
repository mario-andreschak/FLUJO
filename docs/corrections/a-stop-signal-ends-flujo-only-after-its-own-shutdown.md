# A stop signal ends FLUJO only after its own shutdown

Next.js answers SIGINT and SIGTERM itself and ends the process as soon as no
request is open. The launcher also passes on a Ctrl+C the terminal already
sent, and the second signal found no listener any more. So FLUJO ended in the
middle of its shutdown: the last lines of the Fleet activity were not saved
(#1961), and stopping the tool servers was cut short. Both launchers now leave
the signals to FLUJO (`NEXT_MANUAL_SIG_HANDLE` in `buildLaunchEnv`), and its
handlers stay armed until the process has ended.

Enforced by:
- `__tests__/security/localInstance.test.ts`
- `__tests__/mcp/sandboxShutdownPaths.test.ts`
- `buildLaunchEnv` in `scripts/launch-next.mjs`
