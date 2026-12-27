# Changes to one package take turns

Installing, updating, deleting and restoring the same package must never change
its Apps, AI models, agents and automations at the same time. Every mutating
package operation uses one package-specific workspace runtime lock. Restoring a
deleted package holds that turn from its first restored member through its final
ledger record. A busy lock is retried, and a lock whose process ended heals
through the runtime-lock owner check.

Enforced by:
- `withPackageOperation` in `src/backend/services/packages/packageOperations.ts`
- `restoreDeletedEntity` in `src/backend/services/trash/entityRestore.ts`
- `withWorkspaceRuntimeLock` in `src/backend/services/enduringAgents/runtimeLock.ts`
- `__tests__/packages/installPackage.test.ts`
- `__tests__/trash/entityRestore.test.ts`
