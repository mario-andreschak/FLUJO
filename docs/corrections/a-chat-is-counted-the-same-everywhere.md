# A chat is counted the same everywhere

The menu said 15 chats need the person, Machines said 66, and turning sign-in on
took 42 chats out of "Needs you". `waitsForPerson` and `isWorkingChat` in
`src/shared/chat/chatNews.ts` say which chats count; every page counts the rows
of the chat store with them, never questions, failures or running helpers. What
the person has seen, pinned and put away before people signed in goes to the one
who turned the sign-in on.

Enforced by: `__tests__/frontend/components/Fleet/MachinesPage.test.tsx`, `__tests__/fleet/fleetDescribe.test.ts`, `__tests__/flow/conversationList.test.ts`
