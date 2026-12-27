# An app update waits for calls that run, and for nothing else

An update cut off every call that took longer than 30 seconds. The answer was
lost, although the work outside may have been done.

The update waits until the calls of the app and its own work are done. It says
so in the row of the app, and "Do not wait" goes on without them: a person who
wants the new version is never held up. It never waits for a model turn, an open
view, a program that is connected or an automation that listens. They last as
long as they like, go on with the next connection, and a turn whose next call
waits for the new version would never end.

Enforced by:
- `isAtWork` in `src/backend/services/mcp/serverBusy.ts`
- `untilNoneRuns` in `src/backend/services/mcp/appInstallations.ts`
- `__tests__/mcp/appInstallations.test.ts`
- `__tests__/frontend/components/AppsPage/appsPage.test.tsx`
