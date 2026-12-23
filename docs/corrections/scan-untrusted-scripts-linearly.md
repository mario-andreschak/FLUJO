# Scan untrusted scripts in linear time

A size limit does not make a scanner safe when it can rescan the remaining
text for every malformed token. Workflow scripts come from people and AI
models, and their checks run synchronously in the browser and backend.

Enforced by:
- `__tests__/flow/workflowScript.test.ts`
- `scanWorkflowCode` in `src/shared/workflowScript.ts`
- `scanWorkflowMetaStart` in `src/shared/workflowScript.ts`
