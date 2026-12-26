# An automation says why it failed with the words and buttons of a chat

With no credit left, a chat said "No credit left at OpenAI" with a way out, and the
automation with the same AI said "It could not finish". A run hands the reason of its chat
on (`reasonOfEnd`), and a page takes the sentence and the buttons from the one place chats
take them from. The next start stands beside a failure and never makes room for it.

Enforced by:
- `__tests__/frontend/automations/automationState.test.ts`
- `__tests__/scheduler/runFacts.test.ts`
