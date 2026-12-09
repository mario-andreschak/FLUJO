# Adding an app saves it with `createServerConfig`, never with an update

Adding an app used `PUT /api/mcp/servers/{name}`, which merges into an app that
already has that name. So a second app called `search` quietly replaced the
first one's settings, and the dialog closed before the save had even finished
(#1551). Add through `mcpService.createServerConfig` (`POST /api/mcp/servers`,
409 when the name is taken), show the card only once it is saved, and keep the
dialog open with `addServerMessage` when the save is refused.

Enforced by:
- `__tests__/frontend/hooks/useServerStatusAdd.test.ts`
- `__tests__/frontend/components/ConfigureTab.test.tsx`
