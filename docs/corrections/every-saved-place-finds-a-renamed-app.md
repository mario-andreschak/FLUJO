# Every saved place finds a renamed app

An app got another name. Automations that waited for it, what a person had allowed it, its list of changes, the package
that brought it, older versions of agents and calls written into a step still used the old name, and nothing said so.

Whatever saves the name of an app follows in `followServerRenames`, or asks `appNames.ts` for the name of today when it
is read. A rename that did not reach every place, because FLUJO stopped or a save failed, goes on with the next start or a minute
later (`stillUsed` in `formerNames`).

The test holds the list of these places and fails when a new one is missing there.

Enforced by:
- `__tests__/mcp/everyPlaceFindsARenamedApp.test.ts`
- `__tests__/chat/chatsFollowRenamedApps.test.ts`
- `followServerRenames` in `src/backend/services/mcp/serverRename.ts`
