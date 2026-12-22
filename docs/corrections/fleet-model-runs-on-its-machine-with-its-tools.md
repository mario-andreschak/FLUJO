# A model used from another machine runs there with that machine's tools, and its machine is the one its id names

"Use here" first saved another machine's model as an ordinary OpenAI-compatible
model whose address was the fleet relay (#1884). On the other machine each
call was a direct model call: Claude and Codex subscriptions refused this
FLUJO's tools and none of that machine's tools ran (#1954). A saved model on
Mario's PC also had the id of one machine and the relay address of another.
A Fleet model now asks the other machine to run it as its agent, never sends
this FLUJO's tools, and takes its machine from its id, rebuilding the relay
address from it when the models are read.

Enforced by:
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/chat/fleetAgentRoute.test.ts`
- `__tests__/shared/fleetModels.test.ts`
- `asFleetModel` in `src/shared/fleetModels.ts`

Verified by:
- `scripts/fleet-use-model-real.mjs` (two throwaway FLUJOs, a real Claude Haiku and Codex model on one, used from the other)
