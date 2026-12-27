# Machine copy history keeps direction and outcome

A copy line names each item, whether it went to or came from the machine, and which items could not be copied. The machine that gets a copy says so for each part as it arrives, never only when the last part does. It says this in the person's language instead of replacing the saved facts with a generic line.

Enforced by:
- `__tests__/frontend/fleet/fleetWiring.test.ts`
- `__tests__/fleet/fleetCopy.test.ts`
- `__tests__/fleet/fleetReceive.test.ts`
