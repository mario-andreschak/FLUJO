# A start of an automation waits, it is not lost and not doubled

A start that FLUJO accepted is one small file in `db/scheduler-starts` until its run begins. It holds no copy of the automation: a start always runs with the settings saved when its turn comes. While it cannot run (another run is going, automations are paused, the automation is switched off or deleted, keys are locked) it waits and wakes by itself. A run that FLUJO did not finish is never started again by itself; the run history offers "Run again". Poll and URL watches write no file, because they find the same change again.

Enforced by:
- `__tests__/scheduler/startLine.test.ts`
- `__tests__/scheduler/overlapStrategy.test.ts`
- `__tests__/scheduler/lockedFire.test.ts`
- `__tests__/scheduler/webhookRoute.test.ts`
- `__tests__/scheduler/mcpEventSteering.test.ts`
