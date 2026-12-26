# A chat is counted the same everywhere

The menu said 15 chats need the person, Machines said 66, and turning sign-in on
took 42 chats out of "Needs you". `waitsForPerson` and `isWorkingChat` in
`src/shared/chat/chatNews.ts` say which chats count. Every page counts the rows of
the chat store with them, and what a machine says about itself counts the rows of
`chatsInList` with them: chats, never single questions or helpers, and a chat that
could not finish only until somebody has looked at it. What
the person has seen, pinned and put away before people signed in goes to the one
who turned the sign-in on.

Enforced by: `__tests__/frontend/components/Fleet/MachinesPage.test.tsx`, `__tests__/fleet/fleetDescribe.test.ts`, `__tests__/flow/conversationList.test.ts`
