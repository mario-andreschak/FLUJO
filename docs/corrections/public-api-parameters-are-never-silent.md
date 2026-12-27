# Public API parameters are never silent

A Responses or Messages request setting must change the run as its public API describes, or the request is refused with an error that names the setting. This includes answer limits on every AI step inside an agent. FLUJO's own callers omit settings the receiving route does not support.

Enforced by:
- `__tests__/responses/requestToChat.test.ts`
- `__tests__/messages/requestToChat.test.ts`
- `__tests__/chat/externalChatStreaming.test.ts`
- `__tests__/chat/streamingResponse.test.ts`
- `__tests__/flow/runInputModelOverrides.test.ts`
- `__tests__/flow/processNodePromptPolicy.test.ts`
- `__tests__/model/fleetAdapter.test.ts`
