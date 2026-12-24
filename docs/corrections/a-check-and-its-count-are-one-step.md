# A pause also holds back work that already waits in line

Workflow helpers that waited for a free place started during a pause, because
the pause was only looked at before they joined the line. The pause is now
looked at again in the same step that starts the helper.

Enforced by:
- `__tests__/flow/workflowEngine.test.ts`
- `__tests__/flow/backgroundChildJob.test.ts`
- `heldBack` in `src/backend/execution/flow/backgroundChildJob.ts`
