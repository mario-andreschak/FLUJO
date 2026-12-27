# A chat that waits for the outside program that asked never says it waits for a person

After FLUJO restarted, a run waiting for a tool result from its caller looked like a failed chat that needed the person. The persisted caller-owned call is the proof that the outside program will continue it, so the chat waits quietly for that request. An interrupted run with an unknown tool effect still needs the person and must not be hidden as a program wait.

Enforced by:
- `__tests__/flow/conversationList.test.ts`
- `__tests__/frontend/chat/list/rowFacts.test.ts`
- `savedWaitOf` in `src/backend/execution/flow/summarizeConversation.ts`
