# The first list of chats shows the newest at once

After an update or a restored backup FLUJO has to open every chat once to know
its name. The page waited for the last of them, 20 seconds and more with
thousands of chats. `openConversationIndex` answers after a moment with what was
read by then, the newest first, `isReading` says that more follow, and the page
says so. Only who acts on a chat that is not there (deleting with helpers, the
copy of a chat, the marks of deleted chats) waits for all with
`openWholeConversationIndex`.

Enforced by:
- `__tests__/flow/conversationIndex.test.ts`
- `__tests__/frontend/components/chatList/list.test.tsx`
