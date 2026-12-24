# A question, form or approval waits until a person answers

A question, form, tool approval or Human step must be saved before it is shown.
It has no expiry. A restart or a parked live provider must leave it answerable, and
the answer must return to the exact saved tool call. Stop and delete end the wait.
Settling the same matter twice must not run its effect twice.

Enforced by:
- `__tests__/flow/pendingInputState.test.ts`
- `__tests__/chat/pendingInputRegistry.test.ts`
- `__tests__/chat/pendingInputRespond.test.ts`
- `__tests__/flow/runQuestionTool.test.ts`
- `__tests__/flow/humanStepWaits.test.ts`
- `__tests__/flow/toolApprovalGate.test.ts`
- `__tests__/api/needsYouRoute.test.ts`
- `persistPendingInput` in `src/backend/execution/flow/pendingInputStore.ts`

Verified by:
- `npm run journey:human-step`
