# The lines FLUJO adds to a message for the AI are never shown as the person's words

The time, the folder and the state of a run stood in names of chats, in the list and in search results, each time a new
kind of line was added. `OWN_LINES` (`src/utils/shared/ownLines.ts`) knows all of them. A new kind of line is added there.

Enforced by:
- `__tests__/shared/ownLines.test.ts`
- `__tests__/shared/conversationTitle.test.ts`
- `__tests__/flow/conversationSearch.test.ts`
