# A migration lock is taken without replacing a lock whose owner is still being published

The lock folder is made by one FLUJO alone, which writes its name into it at once. A
folder without a name is one of a FLUJO that is just starting, until it is older than
any start needs for that. Then it was left by one that ended in between, also when a
cut or empty file lies in it, and the next start takes it away.

Enforced by:
- `__tests__/backend/marksOfEndedProcesses.test.ts`
- `acquireLock` in `src/backend/services/workspace/migration.ts`
