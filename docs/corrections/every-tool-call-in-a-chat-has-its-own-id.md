# Every tool call in a conversation has an id of its own, also when the model's server counts from zero again

A call and its answer are joined by id in every place that reads a conversation.
Some model servers number the calls of each reply from zero, so the second
`call_0` looked answered already: the tool did not run, a hand-off got no answer
and the turn never ended. The ids are made unique where they enter FLUJO: in the
model's reply (live pieces and finished call alike) and in the history at the
start of a turn. Do not work around a repeated id where a conversation is read.

Enforced by:
- `__tests__/flow/toolCallIds.test.ts`
- `__tests__/flow/selfHostedToolScriptRuns.test.ts`
- `createReplyToolCallIds` in `src/backend/execution/flow/toolCallIds.ts`
- `giveToolCallsOwnIds` in `src/backend/execution/flow/conversationLog.ts`
