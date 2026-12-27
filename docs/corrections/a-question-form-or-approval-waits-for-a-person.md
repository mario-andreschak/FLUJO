# A question, a form or an approval waits until a person answers; no time limit, restart or count ends it

Approvals gave up after 30 minutes, forms after 5 and questions after 30, and a
restart lost all of them. Each one is now saved with its chat
(`savePendingInput`) before the person sees it, and ends only with an answer, a
stop, a deletion or a new message. When the program that asked is gone, the
answer becomes the result of exactly the tool call that asked, and the run goes
on from the saved history. The first answer counts, and an approved call runs
once. An answer that could not be saved is never used up: the same click works
again. A chat that asks and that the disk did not take is saved again until it
does (`saveChats`). New code that asks a person uses `savePendingInput`, and every way to
answer goes through `answerPendingInput`. How each kind of AI waits:
`docs/architecture/human-input-waiting.md`.

Enforced by:
- `__tests__/flow/waitingForPerson.test.ts`
- `__tests__/flow/pendingInputSaveFailure.test.ts`
- `__tests__/chat/pendingInputRegistry.test.ts`
- `__tests__/chat/pendingInputRespond.test.ts`
- `__tests__/api/needsYouRoute.test.ts`
- `__tests__/mcp/toolCallsInFlight.test.ts`
- `savePendingInput` in `src/backend/execution/flow/pendingInputs.ts`
- `answerPendingInput` in `src/backend/services/pendingInputs/answerPendingInput.ts`
