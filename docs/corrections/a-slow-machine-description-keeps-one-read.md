# A slow machine description keeps one read running

Callers in one workspace join the same machine description read. Each part
returns its last completed value after six seconds while its one read keeps
going in the background. A linked machine with an older complete description
stays online when a background read times out and shows a quiet slow-answer
status instead of a problem.

Enforced by:
- `describeThisMachine` in `src/backend/services/fleet/overview.ts`
- `__tests__/fleet/fleetDescribe.test.ts`
- `__tests__/fleet/overviewControls.test.ts`
- `__tests__/frontend/components/Fleet/MachinePanel.test.tsx`
