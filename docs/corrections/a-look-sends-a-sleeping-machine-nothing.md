# A look sends a sleeping machine nothing

A `background` call only leaves out FLUJO's own waking. A cloud machine that
sleeps when idle still starts, and costs money, as soon as a request reaches
its address. A read that only shows something to the person therefore asks
first whether the machine sleeps (`describeManaged`), and sends a sleeping one
nothing.

Enforced by:
- `remoteResources` in `src/backend/services/fleet/overview.ts`
- `__tests__/fleet/fleetWakeOnUse.test.ts`
