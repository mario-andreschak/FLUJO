# A chat in memory counts only while its file is the one it was read from

Two FLUJO can use one data folder. A chat that was open in one of them stayed in
its memory as it was, while the other one gave it a name or took messages out. The
next message was then answered with the old copy: the name was gone again, and the
AI heard what the person had taken out. Looking at the owner of the last run did not
help, because only a run changes that.

So a copy remembers the time and the size of the file it was read from or saved as.
`loadConversationState` compares them and reads the chat again when the file is
another one. Whoever takes a chat from `getConversationStates()` directly to work
with it calls `forgetOutdatedCopy` first.

Enforced by:
- `__tests__/chat/twoFlujoOneChat.test.ts`
- `forgetOutdatedCopy` in `src/backend/execution/flow/conversationStateCache.ts`
