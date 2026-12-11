# Tool descriptions state facts once; a rule the run enforces is checked at run time, not shouted

Hand-off tools said "REQUIRED", "You MUST pass a prompt" and "exactly ONCE" because
nothing checked an empty brief: a target with no instruction of its own then started
with nothing and the chain stalled (#169, #307). Model makers advise plain text that
says why, and strong models over-follow capitals. Now a hand-off or sub-agent call
whose required brief is empty is answered with a tool error ("The "prompt" argument
is empty; writer has no instruction of its own. Call again with the brief.") and the
model tries again; the run never routes through it. The texts say the fact once.

Enforced by:
- `__tests__/flow/handoffArgumentCheck.test.ts`
- `__tests__/flow/handoffToolSchema.test.ts`
- `refusedHandoffCalls` in `src/backend/execution/flow/handoffArgumentCheck.ts`
