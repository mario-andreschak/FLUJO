# A change never adds an app

Two people gave the same app a new name at the same moment. The second change went to a name that was no longer there,
and that made a second, empty app. Other changes to the old name were lost.

`updateServerConfig` changes the app with that name, or the one that had it last (`appCalled`). It adds one only with
`add`, `createOnly` or `addBeside`.

Enforced by:
- `__tests__/mcp/serverConfigSavesTakeTurns.test.ts`
- `updateServerConfig` in `src/backend/services/mcp/serverConfigUpdate.ts`
