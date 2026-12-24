# A page of a chat is read from the message files it lies in, never from the whole chat

Opening a chat used to read and parse its whole log twice and cut the answer to
200 messages afterwards. The state file now says how many messages each message
file holds and which ids, so the last page of a chat with 100,000 messages needs
one or two files. A chat is read as a whole only when it must be put together
first: it was saved by an older FLUJO, or a crash left its log ahead of its files.

Enforced by:
- `__tests__/flow/chatFiles.test.ts`
- `readConversationPage` in `src/backend/execution/flow/conversationPage.ts`
