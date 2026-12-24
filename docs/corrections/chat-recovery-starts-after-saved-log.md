# After a restart a chat goes on from the log position it was saved with

The first message after a restart used to read the whole log for the next
number, and recovery compared every logged message with every other one. A saved
chat remembers how much of the log it holds, and only what comes after is read.
Without that position (an older FLUJO, a lost message file) the log is read once
from its start, in one pass.

Enforced by:
- `__tests__/flow/conversationLog.test.ts`, `__tests__/flow/chatFiles.test.ts`
- `recoverMessagesFromLog` in `src/backend/execution/flow/conversationLog.ts`
