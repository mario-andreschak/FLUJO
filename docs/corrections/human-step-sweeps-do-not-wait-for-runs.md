# A Human step sweep starts every due continuation without waiting for an earlier run to end

One long agent run must not hold later saved answers or deadlines back. Each
continuation uses the existing conversation and run admission controls.

Enforced by:
- `__tests__/backend/services/idleSweeps.test.ts`
- `sweepHumanTasks` in `src/backend/services/humanTasks/humanTaskSweep.ts`
