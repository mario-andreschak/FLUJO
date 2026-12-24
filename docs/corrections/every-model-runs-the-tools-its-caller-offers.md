# Every model FLUJO serves runs the tools its caller offers

An app that calls `/v1/responses`, `/v1/messages` or `/v1/chat/completions` with
tools must get the model's calls back and continue the same turn with its results,
whatever the model is: a provider that answers one request at a time, a model that
runs its own tool loop (Claude subscription, Codex, Antigravity), a fallback policy
or a flow. FLUJO used to refuse tools for the subscription adapters
(`tools_not_supported_for_this_model`) and to ignore them for flows, and the model
card warned that tool calls were unsupported (#1975). A new adapter or a new way to
reach a model needs a row in the every-adapter test; a missing row fails it. A row
that does not work yet is listed in `KNOWN_FAILING` with the issue that fixes it, and
runs as a test that must fail: it never passes without a real round trip, and the
test reports when the fix lands so the row leaves the list.

Tools whose shape the provider defines count too (`bash`, `shell`, `computer` and so
on, #1980): what the app runs is offered to every model, and what only the provider can
run is named to the app, and to a model it asks directly, never dropped in silence.

Enforced by:
- `__tests__/messages/requestToChat.test.ts`
- `__tests__/responses/requestToChat.test.ts`
- `withLeftOutToolsNote` in `src/shared/leftOutTools.ts`
- `__tests__/model/clientToolsEveryAdapter.test.ts`
- `__tests__/flow/callerToolsInRuns.test.ts`
- `__tests__/messages/clientToolsSubscription.test.ts`
- `__tests__/responses/clientToolsSubscription.test.ts`
- `MODEL_ADAPTERS` in `src/shared/types/model/provider.ts`
