# A chat that is saved at this moment is never shown as broken

The list for other programs looked at every chat file first and opened it then. A
chat that was saved in between stood in the list as "Error Loading", without its
agent. Lists of chats come from the index: it opens a file once and looks at what
it has opened, and every list says the same about a chat.

Enforced by: `__tests__/chat/conversationContentSearch.test.ts`
