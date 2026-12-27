# Accepted outside work keeps one worker

An outside agent that has named its task owns that turn until the task ends or
Stop cancels it. A temporary failure while reading the task or saving its local
pointer keeps following the accepted task, even when the agent is a member of a
First this, then that list. Another member takes over before the outside agent
has accepted the work, or after an hour without a word from it, so that nobody
waits for ever.

Enforced by:
- `__tests__/a2a/a2aClient.test.ts`
- `__tests__/model/a2aAdapter.test.ts`
- `A2AConversationTurn.failedToReach` in `src/backend/services/a2a/client.ts`
