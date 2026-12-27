# The first list of chats shows the newest at once

After an update or a restored backup FLUJO has to open every chat once to know
its name. The page waited for the last of them, 20 seconds and more with
thousands of chats. `openConversationIndex` answers after a moment with what was
read by then, the newest first, `isReading` says that more follow, and the page
says so below the chats, where no row moves when it goes. Only who acts on a chat
that is not there (the copy of a chat, the marks of deleted chats) waits for all
with `openWholeConversationIndex`. Deleting a chat never waits: it ends at once,
and a helper or an older version that is read later goes after it. A file that
holds no chat is remembered as such and is not read again until it changes.

A chat that is opened waits only for what is its own. It waited for the notes of
all agents with memory and for the questions of all chats, 5 seconds with 13,000
chats. Now `readChatSnapshot` names its chat to `openChats` and
`followMatters`, and the others follow as changes with later numbers.

Enforced by:
- `__tests__/flow/openChatAfterStart.test.ts`
- `__tests__/flow/conversationIndex.test.ts`
- `__tests__/flow/conversationTrash.test.ts`
- `e2e/features/chat-list.spec.mjs`
- `__tests__/frontend/components/chatList/list.test.tsx`
