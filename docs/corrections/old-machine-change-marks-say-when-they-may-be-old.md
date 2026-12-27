# Old machine change marks say when they may be out of date

A failed refresh keeps the useful last result, labels it as possibly old, and tries again by itself.

Enforced by:
- `__tests__/frontend/components/MachineChanges.test.tsx`
- `useMachineChangesState` in `src/frontend/components/MachineChanges/machineChanges.ts`
