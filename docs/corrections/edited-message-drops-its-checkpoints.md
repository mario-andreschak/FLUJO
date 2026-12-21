# Changing the text of a message drops every turn checkpoint that folds it, so the next request folds again from the new text

A checkpoint quotes, summarizes and archives the messages it folds and is
never recomputed. When a paused chat's message was edited (#1877), the
checkpoint kept sending the old text as a standing rule and a turn line.
Any route that changes a saved message's content calls
`checkpointsAfterEdit` before it saves the state.

Enforced by:
- `checkpointsAfterEdit` in `src/backend/execution/flow/context/checkpoint.ts`
- `__tests__/chat/editStateFoldedMessage.test.ts`
