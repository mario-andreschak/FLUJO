# Deletes of automations, tickets, agents with memory and their tasks use the trash

Deleting an automation, a ticket, an agent with memory or one of its tasks is never refused because it runs, is selected or is one of many. It works at once, a run that is going finishes, and "Undo" brings it back. Everything deleted this way goes through the one trash service of the workspace (`src/backend/services/trash`), stays reachable under "Recently deleted", and goes for good after 30 days together with what belongs to it. Do not write a second trash for another kind of thing: add the kind to `entityRestore.ts`. Only chats have their own trash (`src/backend/execution/flow/conversationTrash.ts`): a chat is many files and folders, which are moved and never copied into a record.

Enforced by:
- `__tests__/trash/trashService.test.ts`
- `__tests__/scheduler/startLine.test.ts`
- `__tests__/backend/services/tickets.test.ts`
- `__tests__/frontend/components/TrashActions.test.tsx`
- `__tests__/frontend/components/PlannedExecutionsRecovery.test.tsx`
- `__tests__/frontend/components/TicketsSection.test.tsx`

Verified by:
- `__tests__/enduringAgents/personaTrash.test.ts`
- `__tests__/enduringAgents/workItemControls.test.ts`
