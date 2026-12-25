# A new name does not stop an app

A rename closed the running app and started it again. Work in it was lost, and in a workspace whose owner may not start
programs it stayed closed. Inside FLUJO the connection keeps the name it began with and is found under every later one:
keep what belongs to a running app in a `ByApp` map or under `connectionCacheKey`, and compare names with `isSameApp`,
all from `src/backend/services/mcp/connectionNames.ts`. Only apps whose approval is given to a name begin again.

Enforced by:
- `__tests__/mcp/renamedAppGoesOn.test.ts`
- `ByApp` in `src/backend/services/mcp/connectionNames.ts`
