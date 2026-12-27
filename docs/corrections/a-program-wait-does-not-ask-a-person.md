# A chat that waits for the outside program that asked never says it waits for a person

After FLUJO restarted, a run waiting for a tool result from its caller looked like a failed chat that needed the person. The caller's next request continues from its own history, so the chat waits quietly for that request.

Enforced by:
- `__tests__/flow/conversationList.test.ts`
- `__tests__/frontend/chat/list/rowFacts.test.ts`
- `savedWaitOf` in `src/backend/execution/flow/summarizeConversation.ts`
