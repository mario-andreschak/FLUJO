# After an approval the same run goes on: only a new message starts a new run id

The approval step sets the status to `running` before it calls `runFlow`, and
`runFlow` kept the run id only for states that wait. Every approval therefore
started a "new" run, which forgot what belongs to one run, such as the guard
against repeated tool calls. Code that ends a pause and then calls `runFlow`
sets `resumesPausedRun`, which `runFlow` uses up once.

Enforced by:
- `__tests__/flow/humanGate.test.ts`
- `__tests__/chat/debugContinueRoute.test.ts`
- `resumesPausedRun` in `src/backend/execution/flow/resumeAfterApproval.ts`
