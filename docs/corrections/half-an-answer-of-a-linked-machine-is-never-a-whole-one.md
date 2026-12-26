# Half an answer of a linked machine is never taken for a whole one, and nothing there is done twice

A broken line ended the turn as finished: the next step of an agent, a goal and an automation went on with half an
answer. Asking a second time did the work of the tools there again. A request has a number now, and whatever asks an
agent of a linked machine asks through `askUntilEnded` (`src/backend/services/fleet/askUntilEnded.ts`), which ends only
with the whole answer or with a reason.

Enforced by:
- `__tests__/chat/linkedMachineAway.test.ts`
- `__tests__/responses/askedAgain.test.ts`
- `__tests__/model/fleetAdapter.test.ts`

Verified by:
- `scripts/fleet-line-out.mjs`
