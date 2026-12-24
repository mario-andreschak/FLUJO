# Scan untrusted scripts in linear time

A size limit does not make a scanner safe when it can read the rest of the
text again for every malformed token. Workflow scripts come from people and AI
models, and their checks run synchronously in the browser and backend. Walk
through such a text once instead of matching it with a pattern that can start
over.

Enforced by:
- `__tests__/flow/workflowScript.test.ts`
