# The Disabled mark of a message is saved with the chat, and every place that hands a chat to an AI leaves such messages out

The mark lived only in the open page. After a reload the message went out again, and a second
opinion could only leave it out when the page named it. `setMessagesDisabled` saves the mark
on the message. What an AI reads of a chat goes through `withoutDisabledMessages`, which also
takes out the tool answers that belong to a disabled call.

Enforced by:
- `__tests__/meetings/disabledMessages.test.ts`
- `__tests__/frontend/components/ChatAgentSwitch.test.tsx`
- `setMessagesDisabled` and `withoutDisabledMessages` in `src/backend/execution/flow/disabledMessages.ts`
