# Saved Human steps rebuild a missing list entry

The conversation is the source of truth. A full startup sweep scans saved chats
and restores any waiting Human step that an earlier list write missed.

Enforced by:
- `__tests__/backend/services/idleSweeps.test.ts`
- `recoverMissingEntries` in `src/backend/services/humanTasks/humanTaskSweep.ts`
