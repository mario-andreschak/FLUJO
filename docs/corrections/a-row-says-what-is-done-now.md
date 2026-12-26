# A row says what is done now

The list showed the last tool a chat had used, also long after it was over, and a chat whose team or helpers worked stood
among the finished ones.

The index of the chats forgets a step when its result is there, names the step of a saved agent that works now, and hears
from each team how far it is (`src/backend/execution/flow/teamsOfChats.ts`). `chatStateOf` counts a team and helpers as work.

Enforced by:
- `__tests__/flow/conversationList.test.ts` (says what is done now, is at work with its team and its helpers)
