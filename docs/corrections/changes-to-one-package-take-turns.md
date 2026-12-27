# Changes to one package take turns

Installing, updating, deleting and restoring the same package must never change
its Apps, AI models, agents and automations at the same time. Every mutating
package operation uses one package-specific workspace runtime lock. The
installer fetches and checks the manifest again inside that turn before it
changes an entity. A busy lock is retried, and a lock whose process ended heals
through the runtime-lock owner check.

Enforced by:
- `withPackageOperation` in `src/backend/services/packages/installPackage.ts`
- `withWorkspaceRuntimeLock` in `src/backend/services/enduringAgents/runtimeLock.ts`
- `__tests__/packages/installPackage.test.ts`
