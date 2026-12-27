# Nobody gets "Don't ask" who did not choose it

The page guessed what a new chat begins with from the newest chat of the workspace. Chats that were brought in say
nothing about it, which was read as "Don't ask", and so was the choice of a colleague. FLUJO now keeps the last choices of
each person (`lastChoices.ts`) and works out in one place what a new chat begins with (`setupOfNewChat`). The page shows
that answer and nothing before it is there.

Enforced by:
- `__tests__/chat/whatANewChatBeginsWith.test.ts`
- `__tests__/frontend/chat/setup/startPage.test.tsx`
- `setupOfNewChat` in `src/backend/execution/flow/chatSetup/newChat.ts`
