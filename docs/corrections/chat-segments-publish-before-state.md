# Chat segments publish before their state

A chat save writes changed message segments under new names before it atomically replaces the state that names them. Only after that state replacement may old segment generations be removed. A crash at any boundary must leave either the earlier complete chat or the later complete chat readable, and the next save removes leftovers.

Enforced by:
- `__tests__/flow/conversationPublicationDurability.test.ts`
- `docs/formal/ConversationWriteHealing.tla`
- `npm run check:formal`
