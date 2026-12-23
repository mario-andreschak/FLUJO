# A saved chat that a run goes on with is loaded through `loadConversationState`, never as the bare snapshot

The snapshot is only written now and then; the messages since then are in the
chat's log. Subflow recovery had its own loader without the log. After a crash
a parent went on without its last messages, several subflows that reported at
the same moment each changed their own copy of the parent, and a parent that
was still marked as running was never continued. `loadConversationState` reads
the log, loads a chat once for all who ask at the same moment and marks work
of a process that is gone as interrupted.

Enforced by:
- `__tests__/flow/subflowRecoveryLeaseStorage.test.ts`
- `loadConversationState` in `src/backend/execution/flow/loadConversationState.ts`
