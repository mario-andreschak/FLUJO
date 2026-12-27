# An output limit belongs only to the answer that reached it

Saved chats and reused subflow sessions keep older capped answers. Callers use the current `FlowRunResult.outputLimitReached`; they never infer the current answer by scanning the whole saved transcript.

Enforced by:
- `__tests__/flow/clockedHistoryAppendOnly.test.ts`
- `__tests__/flow/SubflowNode.manyJobs.test.ts`
- `__tests__/chat/externalChatStreaming.test.ts`
- `outputLimitReachedSince` in `src/backend/execution/flow/runFlowResult.ts`
