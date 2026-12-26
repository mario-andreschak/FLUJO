# Deleting many things is one request that goes to its end without the page

The page deleted 400 agents with 400 requests, one after the other. Undo came
after minutes, and closing the page left half of them. "Delete all" of the
chats was refused because one row in the list was not a chat.

The page names everything in one request: `deletionsService.delete` for agents,
automations, apps and AI models, `conversations/delete` for chats. The server
does it to its end, says how far it is, and one Undo brings back exactly what
went. What it does not know it leaves out and says so in `kept`; one unknown id
never refuses the others. A new kind of thing gets a line in
`src/app/api/deletions/addresses.ts` and uses `useDeletion`, which also asks
before more than ten.

Undo is the same kind of work, `deletionsService.undo`: it is asked until the server
answers, also when the connection was gone, says how far it is, and its notice
stays until all is back. The server writes down after each thing how far a
deletion and its Undo are, so a restart in the middle loses neither.

Enforced by:
- `__tests__/api/deletionsRoute.test.ts`
- `__tests__/trash/deletions.test.ts`
- `__tests__/frontend/components/useDeletion.test.tsx`
- `__tests__/chat/conversationListRoutes.test.ts`
