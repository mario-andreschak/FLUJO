# Only the machine change someone saw is kept or undone

A later change to the same item stays open until the person has seen its updated difference and chooses what to do with it.

Enforced by:
- `__tests__/fleet/machineChanges.test.ts`
- `machineChangeRevision` in `src/backend/services/fleet/machineChanges.ts`
