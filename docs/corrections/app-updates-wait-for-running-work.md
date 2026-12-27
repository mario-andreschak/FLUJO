# App updates wait for work using the current version

An App update closes admission to every App in the changing folder before it
reports that the files are changing. Work already using the current version
drains normally. Later tool calls, proxy requests, App requests and App sockets
wait for the new version. Event automations that keep an App connected rest
before the drain and start listening again after the new or restored version
starts. The fence stays closed through the installer's own restart and is
released on every exit.

Enforced by:
- `beginRuntimeDrain` and `holdRuntimes` in `src/backend/services/mcp/lifecycleCoordinator.ts`
- `untilNoneRuns` in `src/backend/services/mcp/appInstallations.ts`
- `restEventTriggersForApps` in `src/backend/services/scheduler/index.ts`
- `__tests__/mcp/appInstallations.test.ts`
