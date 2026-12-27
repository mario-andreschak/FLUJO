# A chain of subflows stops when it goes in a circle, never because it is long

Use `callsGoInACircle` from `src/backend/execution/flow/flowCallChain.ts`, or a
set of what was already visited, instead of counting how deep a call is.

Enforced by:
- `__tests__/chat/runFlow.test.ts`
- `__tests__/mcp/internalTools.test.ts`
- `__tests__/flow/humanStepWaits.test.ts`
- `findHumanTaskOwner` in `src/backend/services/humanTasks/answerHumanTask.ts`
- `waitingRootOf` in `src/backend/services/humanTasks/continueHumanTask.ts`
- `endWaitingRun` in `src/backend/services/humanTasks/dropHumanTask.ts`
