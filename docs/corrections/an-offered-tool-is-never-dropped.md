# An offered tool is never dropped

A model that runs its own tool loop gets every tool it is offered: FLUJO's own tools
run through FLUJO, the calling app's tools through the app. A tool with no way to run
makes the adapter stop before it starts, with `The tool "<name>" was offered without
a way to run it.`, never a quiet gap in the model's tool list. The same holds for a
flow step: an app tool whose name clashes with one of the step's tools is offered as
`app_<name>`, not left out. Every tool a Process step can offer has a way to run in
a model's own tool loop; a new kind of FLUJO tool fails the coverage test until it
gets one.

Enforced by:
- `__tests__/model/claudeCallerTools.test.ts`
- `__tests__/model/codexAdapter.test.ts`
- `__tests__/model/antigravityCliAdapter.test.ts`
- `__tests__/flow/callerToolsInRuns.test.ts`
- `__tests__/flow/selfOrchestratedToolCoverage.test.ts`
- `offeredToolWithoutWayToRun` in `src/backend/services/model/adapters/types.ts`
- `callerToolOfferName` in `src/backend/execution/flow/callerToolOffers.ts`
