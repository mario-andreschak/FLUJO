# A yes runs the tool the person was asked about, at once and once, also when it is one of FLUJO's own

A helper, a workflow or a second opinion has no app, so the answer did not find
its tool. The yes was used up, the AI made the call again and the person was
asked again, without end. The two ways of asking (the pause of a run and the
question of a program that is still there) decide with `stillToAsk`, which also
uses a kept yes when the call has to be made again. What an answer runs comes
from the tools the step offered, never from a list of its own.

Enforced by:
- `__tests__/chat/ownToolsAfterAYes.test.ts`
- `stillToAsk` in `src/backend/execution/flow/toolApprovalGate.ts`
