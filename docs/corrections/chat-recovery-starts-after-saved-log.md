# Chat recovery starts after the saved log position

A saved chat records the durable byte position and event sequence it already covers. Recovery folds only the later log events over those saved messages. Chats without a position still use the complete legacy log, and inline messages written by an older FLUJO take precedence over stale segment metadata.

Enforced by:
- `__tests__/flow/conversationLog.test.ts`
- `__tests__/flow/conversationPublicationDurability.test.ts`
- `src/backend/execution/flow/conversationLogPosition.ts`
