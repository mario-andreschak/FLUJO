# A machine too old for the chat's tools says so

A Fleet model on a machine that runs an older FLUJO could answer without the
tools the chat offered, and the chat would look as if the tools had run (#1954).
No adapter may drop tools silently. When the other machine refuses the tools,
or an agent there answers without the Fleet mark while tools were offered, the
turn fails with "<machine> needs FLUJO <version> or newer for tools; update it
on the Fleet page." (`FLEET_CALLER_TOOLS_SINCE` in `src/shared/fleetModels.ts`),
and the model card Test fails with the same words.

Enforced by:
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/model/testToolConnection.fleet.test.ts`
