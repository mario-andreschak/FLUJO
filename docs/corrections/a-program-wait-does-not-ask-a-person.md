# A chat that waits for the outside program that asked never says it waits for a person

After FLUJO restarted, a run waiting for a tool result from its caller looked like a failed chat that needed the person. The run writes down which calls the outside program does itself (`byCaller`). When only such calls were open, the chat waits quietly for that program at its place by date. An interrupted run with any other open call still needs the person.

Enforced by:
- `__tests__/flow/callerToolsInRuns.test.ts`
- `__tests__/flow/conversationList.test.ts`
- `__tests__/frontend/chat/list/rowFacts.test.ts`
- `savedWaitOf` in `src/backend/execution/flow/summarizeConversation.ts`
