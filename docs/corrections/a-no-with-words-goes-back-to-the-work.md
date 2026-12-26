# What a person writes about the work goes back to the AI that did it

A person who answers the question of a step with "no" and a few words wants the
work to be different. The run used to stop there, or the whole agent began anew
and the message was lost on the way. Take the step with `stepBehind`, never the
start of the agent, and give it the words as a message that holds for all of its
tool rounds (`injected`).

A message written while the question is open goes the same way, but it decides
nothing: it may as well say "yes, that is good". Never record it as a no. The
step asks again, and only its buttons are an answer.

Enforced by:
- `__tests__/flow/humanStep.test.ts`
- `__tests__/flow/buildNodeContext.test.ts`
- `takeMessageAsAnswer` in `src/backend/execution/flow/messageAsAnswer.ts`
