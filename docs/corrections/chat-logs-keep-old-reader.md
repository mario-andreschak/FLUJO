# Chat log parts keep the old reader working

Complete 16 MB log parts are derived from the durable JSONL stream. The JSONL remains intact as the compatibility copy, so FLUJO 3.51.4 can rebuild segmented chats. Missing parts are rebuilt from that stream on the next full read or append, and deleting the chat removes both forms.

Enforced by:
- `__tests__/flow/conversationLog.test.ts`
- `src/backend/execution/flow/conversationLog.ts`
