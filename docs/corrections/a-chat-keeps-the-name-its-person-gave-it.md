# A chat keeps the name its person gave it, and a rename never waits for a run

FLUJO may only replace a title it made itself: `firstWordsTitle` holds that title,
and it must still be the chat's title at the moment of saving, not only when the AI
was asked for a name. A rename while the AI works used to wait until the run was
over, sometimes for an hour. Settings of a chat that a run is using go into that
run's own state with `saveDuringRun`.

Enforced by:
- `__tests__/flow/chatNames.test.ts`
- `saveDuringRun` in `src/backend/execution/flow/conversationChange.ts`
