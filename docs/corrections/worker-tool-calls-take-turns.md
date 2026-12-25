# Tool calls of a FLUJO that works for another FLUJO take turns (`src/backend/services/mcp/workerToolPlaces.ts`); none is refused because many are open

The worker side refused a tool call when 100 were open in one run, 10,000 in
all, or when a fifth parent was set up (#2019). Those numbers said nothing about
the computer: 100 programs at once were allowed on a machine with two
processors. A call now waits for one of the places, which follow the number of
processors, before its time limit starts. The place is given back when the call
ends in any way, so nothing stays taken after a run.

Do not add a count that refuses a call. Work that must not all run at once goes
through `waitingLine(name)` (`src/utils/waitingLine.ts`): a program that hangs
never holds the others up, because the oldest one goes ahead when nothing moved
for a while.

Enforced by:
- `__tests__/executionExtensions/originalOwnerAuthority.test.ts`
- `__tests__/flow/controllerNativeTools.test.ts`
- `__tests__/utils/waitingLine.test.ts`
