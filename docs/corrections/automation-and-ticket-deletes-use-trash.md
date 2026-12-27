# Deleting works at once, is never refused because of use, and goes through the one trash

Deleting an agent, app, AI model, package, automation, ticket, agent with memory or one of its tasks is never refused because it runs, is used, is selected or is one of many. It works at once and asks nothing, a run that is going finishes with what it started with, and "Undo" brings everything back. A delete changes nothing in the places that used the thing: they say that they need another one, and work again once it is restored. Everything deleted this way goes through the one trash service of the workspace (`src/backend/services/trash`), stays reachable under "Recently deleted", and goes for good after 30 days together with what belongs to it. Do not write a second trash for another kind of thing: add the kind to `entityRestore.ts`. Only chats have their own trash (`src/backend/execution/flow/conversationTrash.ts`): a chat is many files and folders, which are moved and never copied into a record.

Whatever runs while a deleted thing comes back or goes for good may look into the trash. The service knows its own turn, so
nothing waits for itself.

Server code deletes an agent only through `deleteFlowAndMoveUses` and an app only through `deleteMcpServerAndMoveUses`; the raw removals below them do not reach the trash.

Enforced by:
- `__tests__/trash/trashService.test.ts`
- `__tests__/architecture/flowDeleteSingleEntry.test.ts`
- `__tests__/flow/flowDeleteInUse.test.ts`
- `__tests__/mcp/mcpServerDeleteInUse.test.ts`
- `__tests__/mcp/idleToolServerSweep.test.ts`
- `__tests__/model/modelDeleteInUse.test.ts`
- `__tests__/packages/uninstallPackage.test.ts`
- `__tests__/scheduler/startLine.test.ts`
- `__tests__/backend/services/tickets.test.ts`
- `__tests__/frontend/components/TrashActions.test.tsx`
- `__tests__/frontend/automations/automationsPage.test.tsx`
- `__tests__/frontend/components/TicketsSection.test.tsx`

Verified by:
- `__tests__/enduringAgents/personaTrash.test.ts`
- `__tests__/enduringAgents/workItemControls.test.ts`
