# A no that says what should be different goes back to the AI that did the work

A person who answers the question of a step with "no" and a few words, or who
simply writes a message while the question is open, wants the work to be
different. The run used to stop there, or the whole agent began anew and the
message was lost on the way. Take the step with `stepBehind`, never the start of
the agent, and give it the words as a message that holds for all of its tool
rounds (`injected`).

Enforced by:
- `__tests__/flow/humanStep.test.ts`
- `__tests__/flow/buildNodeContext.test.ts`
- `takeMessageAsAnswer` in `src/backend/execution/flow/messageAsAnswer.ts`
