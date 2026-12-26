# Whether an AI may ask the person is decided by `offersQuestionTool`, not by how its agent was made

The card for questions existed, but only a setting nobody saw switched it on, so
no plain chat and no new agent could ask. Without a choice in the step it is
offered wherever a person writes in the chat now, whoever began it, also in the
chat of an automation. Another program that uses an agent through `/v1` has
nobody who sees the card, so it does not get it. `allowQuestion` false takes it
away, true keeps it also in a run nobody watches.

Enforced by:
- `__tests__/flow/mayAskThePerson.test.ts`
- `offersQuestionTool` in `src/backend/execution/flow/handlers/runQuestionTool.ts`
