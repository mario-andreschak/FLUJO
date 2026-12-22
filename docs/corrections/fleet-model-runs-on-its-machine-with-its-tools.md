# A model used from another machine runs there with that machine's tools and the chat's, and its machine is the one its id names

"Use here" first saved another machine's model as an ordinary OpenAI-compatible
model whose address was the fleet relay (#1884). On the other machine each
call was a direct model call: Claude and Codex subscriptions refused this
FLUJO's tools and none of that machine's tools ran (#1954). A saved model on
Mario's PC also had the id of one machine and the relay address of another.
A Fleet model now asks the other machine to run it as its agent, and takes its
machine from its id, rebuilding the relay address from it when the models are
read.

The first fix sent none of this FLUJO's tools, and the model card said tools
were unsupported. Mario: "we fix the issue, we dont just hide the warning".
The tools the chat offers now travel to the other machine over the Responses
API, the model there calls them, and the calls come back and run here; the
card Test runs the same tool round trip as for any other model.

The first tests of the other machine's side replaced the run engine with a
stand-in, and passed while the engine there could not hand a call back. The
round trip is now also tested through the real run engine
(`responsesCallerToolsRun.test.ts`): the caller's tool reaches the model, its
call comes back as a `function_call` item, and the result continues the same
run.

Enforced by:
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/responses/fleetAgent.test.ts`
- `__tests__/responses/responsesCallerToolsRun.test.ts`
- `__tests__/flow/quickChatFleet.test.ts`
- `__tests__/model/testToolConnection.fleet.test.ts`
- `__tests__/shared/fleetModels.test.ts`
- `asFleetModel` in `src/shared/fleetModels.ts`

Verified by:
- `scripts/fleet-use-model-real.mjs` (two throwaway FLUJOs, a real Claude Haiku and Codex model on one, used from the other)
