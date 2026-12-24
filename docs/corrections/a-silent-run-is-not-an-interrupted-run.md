# A chat that is saved as running was only cut off when nothing here works on it

The chat list took "running, but no news on its own channel" as cut off by a
restart. The news of a sub-agent goes to the chat that started it, so a
sub-agent that waited for its turn at a model on this computer was shown as
failed until its AI began to answer. Ask `hasRunHere` before calling a run
interrupted.

Enforced by:
- `__tests__/chat/conversationListRoutes.test.ts` (both chat lists)
- `__tests__/flow/backgroundChildJob.test.ts` (a sub-agent waiting for a free place)
- `hasRunHere` in `src/backend/execution/flow/runsHere.ts`
