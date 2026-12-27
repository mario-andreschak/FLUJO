# Chat app names and tool actions use the words people see

A chat names a built-in app the same way as the Apps page. An app of another machine has that name with the machine behind it, also when FLUJO passes the call on. Approval cards, the chat list and Steps say what a tool does as a sentence instead of showing its saved program name.

Enforced by:
- `__tests__/frontend/chat/talk/cards.test.tsx`
- `__tests__/frontend/chat/talk/steps.test.tsx`
- `__tests__/frontend/chat/list/rowFacts.test.ts`
- `__tests__/shared/stepLineOf.test.ts`
- `__tests__/flow/namesOfAppsInSteps.test.ts`
- `__tests__/flow/toolCallEvents.test.ts`
- `__tests__/approvals/askedCall.test.ts`
- `__tests__/chat/automationConversationSummary.test.ts`
