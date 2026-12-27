# App updates wait for work using the current version

An App update must not disconnect the running version while a tool call, App
request or App socket is using it. The installer asks `waitUntilUnused` to
include request holds and keeps waiting in abortable turns until the current
work ends. Reconnects still ignore their own holds.

Enforced by:
- `waitUntilUnused` in `src/backend/services/mcp/lifecycleCoordinator.ts`
- `untilNoneRuns` in `src/backend/services/mcp/appInstallations.ts`
- `__tests__/mcp/appInstallations.test.ts`
