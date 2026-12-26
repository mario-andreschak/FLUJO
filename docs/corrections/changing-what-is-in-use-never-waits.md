# Changing or deleting an AI model or an app never waits for the work that uses it: that work ends on the version it started with, and everything new gets the changed one

A long agent chat uses its model and its apps for hours. When a change waited
for that work and then gave up, nobody could change a model or an app while any
chat ran (#1766). A step works on the copy of the model it was given at its
start, and a call to an app keeps its connection until it ends.

An app that is still trying to start is not at work yet, so a change ends that
start at once. Whoever waited for it gets the app as it is now, never an error.

Enforced by:
- `__tests__/model/modelCatalogEditWhileRunning.test.ts`
- `__tests__/model/modelCatalogDispatch.test.ts`
- `__tests__/mcp/configUpdateReconnect.test.ts`
- `__tests__/mcp/unfinishedStart.test.ts` (an app that is still trying to start)
- `__tests__/mcp/capabilitiesService.test.ts`
- `admitCatalogModel` in `src/backend/services/model/catalogAdmission.ts`
- `closeAfterRunningCalls` in `src/backend/services/mcp/mcpLeasePool.ts`
