# Old machine resource lists show when they may be out of date

A failed refresh keeps the last useful list, shows its last successful check, and tries again by itself.

Enforced by:
- `__tests__/frontend/components/Fleet/MachineDetails.test.tsx`
- `useMachineResources` in `src/frontend/components/Fleet/page/useMachineResources.ts`
