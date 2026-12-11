# Every eval case passes with a model that plays it perfectly before any paid round

The first dry run of the #1701 eval failed every tool case: the stand-in model looked for
FLUJO's internal tool names, while providers get `<server>_<tool>` on the wire, and a
comparison never counted hand-offs, which route the run instead of reaching the tool
layer. A broken case or stand-in then reads as a model failure and wastes a measuring
round. The case set now runs in-process through the real comparison service, engine and
MCP service with a stand-in model that plays each case perfectly; every case must pass
and no tool call may reach the stand-in server.

Enforced by:
- `__tests__/harness/evalCaseSet.test.ts`
- `scripts/harness-eval/validate-summary.test.mjs`
