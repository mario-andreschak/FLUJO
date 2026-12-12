# Adding a model that changes no model a running call uses never waits for running model calls; only changing or deleting a model does

A long agent chat holds the model catalog for hours. When every catalog edit
waited for running calls and then gave up, no model could be added for as long
as any chat ran (#1766). An addition that `isIndependentAddition` accepts
changes no model a running call uses, so it is saved at once, and a call's next
turn still accepts the catalog.

Enforced by:
- `__tests__/model/modelCatalogAddWhileBusy.test.ts`
- `__tests__/workspace/modelCatalogAdmission.test.ts`
- `isIndependentAddition` in `src/backend/services/model/catalogAdmission.ts`
- `withModelCatalogFilesystemAdditionLease` in `src/backend/services/enduringAgents/runtimeLock.ts`

Verified by:
- `__tests__/enduringAgents/modelCatalogLeaseLifetime.test.ts` (run with `node scripts/run-local-jest.cjs`)
