# Saving what a local app starts needs host access

FLUJO starts a saved local app later, also by itself and for other people. So
the check where a program starts is not enough: a person without host access
could change the command and wait for somebody who has it.

`launchChangeRefused` refuses a save that adds a local app outside a container,
or changes its command, arguments, folder or environment. It compares with
`stdioConfigKey`, the same key that decides whether a running app must be
started again, so a new launch setting is covered as soon as it matters. It
compares the values the app receives, not how they are stored: an older plain
secret that this save encrypts is no change. A backup restore writes the app
list without `updateServerConfig`, so `restoreServerConfigs` asks the same
question for each app.
Renaming, switching off, moving to a folder and deleting stay open to everybody
who may edit the workspace: never guard the whole save or the delete.

Enforced by:
- `launchChangeRefused` in `src/backend/services/mcp/serverConfigUpdate.ts`
- `receivedEnvironment` in `src/backend/services/mcp/serverConfigSave.ts`
- `restoreServerConfigs` in `src/backend/services/mcp/serverConfigRestore.ts`
- `stdioConfigKey` in `src/backend/services/mcp/connection.ts`
- `__tests__/accounts/hostAccess.test.ts`
- `__tests__/mcp/mcpRestApi.test.ts`
