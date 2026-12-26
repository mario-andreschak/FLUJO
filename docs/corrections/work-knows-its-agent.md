# Work that begins knows its agent, whoever made the chat

Chats made by programs, and those of older versions, keep no copy of their agent and take
the newest one for every answer. They still get a copy when work begins (`takeNextSetup`,
`chosen.newest: 'always'`), so an app, an agent or an AI that is deleted meanwhile stays
until the work ends, and "how many chats use it" counts them. Never look for a chat's
agent in the saved ones while it works.

Enforced by:
- `__tests__/chat/workKnowsItsAgent.test.ts`
- `__tests__/chat/oneKindOfChat.test.ts`
