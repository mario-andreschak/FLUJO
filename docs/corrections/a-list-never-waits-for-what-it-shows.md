# A list is there at once and never waits for the things it lists

Automations could not be opened for a minute after a start, Connected Apps
asked once for each app, and Fleet waited for its slowest machine. A page is
answered with what FLUJO knows already. What an app, a machine or the start of
FLUJO still has to say is asked beside that, and told with `tellChange` when it
is different, so the page reads it again.

Enforced by:
- `__tests__/fleet/fleetAtOnce.test.ts`
- `__tests__/mcp/appStatusesOnce.test.ts`
- `__tests__/frontend/components/ServerCardAccess.test.tsx`
- `__tests__/scheduler/schedulerService.test.ts`
- `__tests__/model/allowanceService.test.ts`
