# A limit is checked and counted in one step, and a pause also holds back work that already waits in line

Workflow helpers were checked against the 1,000 of one go-ahead first and
counted after an `await`. Helpers that went on together after a pause or a
go-ahead all passed the check before the first was counted. Helpers that
waited for a free place also started during a pause, because the pause was
only looked at before they joined the line.

Enforced by:
- `__tests__/flow/workflowEngine.test.ts`
- `__tests__/flow/backgroundChildJob.test.ts`
- `heldBack` in `src/backend/execution/flow/backgroundChildJob.ts`
