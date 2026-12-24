# Code that reads the answer of a finished run asks `finalAnswerOfTurn`, so an answer written beside the hand-off to Finish is not lost

FLUJO asks a model to write its answer and hand off to Finish, and models often do
both in one message, sometimes with another tool call. Meetings and the A2A server
each looked for the answer on their own and skipped every message with a tool call:
the guest counted as silent, and the A2A caller heard that there was no answer.
`finalAnswerOfTurn` holds the one rule: text or media counts in a message without a
tool call, or in the last message written when its hand-off was taken. Give it all
messages of the turn, the tool results too, because they say whether it was taken.

What the run itself does when a model writes nothing is a rule of its own:
`docs/corrections/finish-never-ends-empty.md`.

Enforced by:
- `__tests__/flow/finishAnswer.test.ts`
- `__tests__/meetings/modelParticipants.test.ts`
- `__tests__/a2a/a2aRealRun.test.ts`
- `finalAnswerOfTurn` in `src/backend/execution/flow/finishAnswer.ts`
