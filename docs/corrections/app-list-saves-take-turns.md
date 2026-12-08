# Changes to the app list take turns, so none is lost

Every change to the Connected Apps list reads the whole list, changes it and
saves it back. Two changes at the same moment (adding two apps, or a sign-in
finishing while an app is edited) both read the old list, and the second save
threw the first change away (#1577).

`saveConfig` now needs a `ServerConfigTurn`, which only `withServerConfigTurn`
in `src/backend/services/mcp/serverConfigTurn.ts` hands out. Read the list and
save it inside one `withServerConfigTurn` call; replacing the whole list (an
import, a restore, test setup) uses `replaceServerConfigs`. Changes wait for
each other in order. A change that never finishes holds the next one back for
at most a minute, then the next one goes ahead, so the list is never blocked
until a restart. To refuse a name already in use, pass `createOnly` to
`updateServerConfig`: the check and the save then happen in the same turn.

Enforced by:
- `saveConfig` in `src/backend/services/mcp/config.ts`
- `__tests__/mcp/serverConfigSavesTakeTurns.test.ts`
- `__tests__/mcp/serverConfigTurn.test.ts`
