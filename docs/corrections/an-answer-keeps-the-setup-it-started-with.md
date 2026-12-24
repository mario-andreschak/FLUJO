# An answer keeps the setup it started with, and a change counts from the next one

A chat can change who answers, the instructions, the apps and the folder at any
time. A change that reached a running answer would mix two setups in one answer,
and a record that is written later would say something that was not true.
`chatSetup/changeSetup.ts` puts a change made during an answer aside
(`nextSetup`), and the record of an answer (`answeredBy`) is written once, when
it starts. Nothing else writes these fields of a chat. Only when the chat asks
before a tool counts at once: a person who picks "Ask first" means the tool that
would run next.

Enforced by:
- `__tests__/chat/setupOfEveryAnswer.test.ts`
- `__tests__/chat/oneKindOfChat.test.ts`
