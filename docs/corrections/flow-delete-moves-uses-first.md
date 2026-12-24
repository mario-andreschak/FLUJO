# Deleting an agent succeeds without a replacement plan and keeps every affected place recoverable

The delete service first saves the agent and its reference snapshots in the workspace trash. A request with no plan removes it at once, lets existing work finish with its copy, repairs places that can continue, and marks choices that still need a replacement. Old callers may still send a plan.

Enforced by:
- `deleteFlowAndMoveUses` in `src/backend/services/flow/flowDeletion.ts`
- `uninstallPackage` in `src/backend/services/packages/installPackage.ts`
- `__tests__/architecture/flowDeleteSingleEntry.test.ts`, `__tests__/flow/flowDeleteInUse.test.ts`, `__tests__/packages/uninstallPackage.test.ts`
