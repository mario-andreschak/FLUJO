# Outside A2A calls never inherit this FLUJO's tools or Fleet models

An A2A caller is an outside application. Naming a local model gives it a direct
model answer with no FLUJO discovery tools, todo tool or Ultracode. Models hidden
from outside applications, including Fleet models, remain unavailable even when
the A2A call was started by a linked machine.

Work that a linked machine started also cannot reach this machine's saved outside
A2A peers through routes or the FLUJO tool server.

Enforced by:
- `__tests__/a2a/a2aRoutes.test.ts`
- `__tests__/fleet/fleetCallerHop.test.ts`
- `synthesizeFlowForModel` in `src/backend/services/a2a/server.ts`
- `fleetToolRefusal` in `src/backend/services/fleet/fleetCaller.ts`
