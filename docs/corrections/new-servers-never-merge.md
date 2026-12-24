# Adding an app saves it with `createServerConfig`, never with an update

Adding an app used `PUT /api/mcp/servers/{name}`, which merges into an app that
already has that name. So a second app called `search` quietly replaced the
first one's settings, and the dialog closed before the save had even finished
(#1551). Add through `mcpService.createServerConfig` (`POST /api/mcp/servers`,
which gives a name that is taken a number), show the app only once it is saved,
and keep the sheet open with the reason when it was not.

Enforced by:
- `__tests__/frontend/components/AppsPage/appsPage.test.tsx`
