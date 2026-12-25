# Every saved place finds a renamed app

An app got another name. Automations that waited for it, what a person had allowed it, its list of changes, the package
that brought it, older versions of agents and calls written into a step still used the old name, and nothing said so.

Whatever saves the name of an app follows in `followServerRename`, or asks `appNames.ts` for the name of today when it
is read. The test holds the list of these places and fails when a new one is missing there.

Enforced by:
- `__tests__/mcp/everyPlaceFindsARenamedApp.test.ts`
- `__tests__/chat/chatsFollowRenamedApps.test.ts`
- `followServerRename` in `src/backend/services/mcp/serverRename.ts`
