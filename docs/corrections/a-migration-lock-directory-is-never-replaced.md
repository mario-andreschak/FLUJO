# A migration lock is taken without replacing a lock whose owner is still being published

The final lock directory is created exclusively. A missing owner is work in progress until the directory is old enough to reclaim, and reclaim removes only the same empty directory.

Enforced by:
- `__tests__/backend/marksOfEndedProcesses.test.ts`
- `acquireLock` in `src/backend/services/workspace/migration.ts`
