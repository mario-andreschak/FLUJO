# The startup sweep keeps trying until every workspace is initialized, and a start that never gets there fails the checks

In development, loading the backend at startup could hit a code file that a
parallel compile was still rewriting. FLUJO logged "workspace initialization
failed" once and gave up for good: no MCP servers, no automations, servers
stuck on "starting up" until a restart (#1642). The startup now tries again
after 1 s, doubling the wait up to 30 s, and prints "Server startup: all
workspaces initialized" once it works. The contributor guide walkthrough and
`flujo-drive launch` fail when the page answers but that failure has no later
success. One workspace that cannot start, for example on a full disk, is tried
again by itself in the same way and keeps no other one waiting.

Enforced by:
- `__tests__/backend/initGating.test.ts`
- `__tests__/backend/instrumentationStartupRetry.test.ts`
- `scripts/flujo-drive.test.mjs`
- `startupStillFailing` in `scripts/flujo-drive.mjs`
