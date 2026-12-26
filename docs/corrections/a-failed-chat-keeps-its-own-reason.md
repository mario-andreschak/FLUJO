# A chat that could not finish keeps its own reason; "FLUJO was closed" stands only where that happened

A failure that may be tried again was shown as "FLUJO was closed while this chat
worked", so people looked for a crash that never happened, and the real advice was gone.
Only work that was under way, has no owner any more and names no reason was closed.
List and card take their words from the same function, `endedWords`.

Enforced by:
- `__tests__/chat/conversationListRoutes.test.ts`
- `__tests__/flow/recoveryCheckpoint.test.ts`
- `__tests__/frontend/chat/list/rowFacts.test.ts`
- `__tests__/frontend/chat/talk/cards.test.tsx`
- `endedWords` in `src/frontend/utils/waitingWords.ts`
