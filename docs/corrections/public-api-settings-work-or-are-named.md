# Public API settings work or are named

A setting of a Responses or Messages request changes the answer as its public API describes, or the response header `x-flujo-ignored-settings` names it. This includes answer limits on every AI step inside an agent. An unknown setting never stops a request: Codex and Claude Code send settings FLUJO does not use with every request. How much the AI should think and the form of the answer never stop one either: send them only to an AI that is known to take them, and ask again without them when it refuses. Refuse only what would make the answer one to another request, and say what to send instead.

Enforced by:
- `__tests__/api/everydayOutsidePrograms.test.ts`
- `__tests__/responses/requestToChat.test.ts`
- `__tests__/messages/requestToChat.test.ts`
- `__tests__/messages/streamBuilder.test.ts`
- `__tests__/messages/messagesService.test.ts`
- `__tests__/chat/externalChatStreaming.test.ts`
- `__tests__/chat/streamingResponse.test.ts`
- `__tests__/flow/runInputModelOverrides.test.ts`
- `__tests__/flow/processNodePromptPolicy.test.ts`
- `__tests__/flow/subflow.test.ts`
- `__tests__/flow/SubflowNode.manyJobs.test.ts`
- `__tests__/flow/subflowRecovery.test.ts`
- `__tests__/backend/services/model/adapters/maxTokens.test.ts`
- `__tests__/responses/streamBuilder.test.ts`
