# Words of somebody else get work of their own

Several people can write in one chat. Work that is under way has the rights of the person it is done for, so what
somebody else writes meanwhile does not enter it. It waits and then gets work of its own, for the person who wrote it.
The same holds for a message into a meeting, a topic for a group in it, an event an automation sends into a running
chat, and input for an agent with memory. Changed words belong to whoever changed them, and a goal to whoever set it or
let it go on.

`startedBy` says for whom work is done. Whatever brings words into running work compares it with the person who wrote
them. The test below lists every such way and fails for a new one that does not ask.

Enforced by:
- `needsWorkOfItsOwn` in `src/backend/execution/flow/chatDelivery.ts`
- `isFromSomebodyElse` in `src/backend/execution/meeting/MeetingEngine.ts`
- `__tests__/accounts/workGoesOnForItsPerson.test.ts`
- `__tests__/chat/sendingIsSafe.test.ts`
- `__tests__/chat/chatGoals.test.ts`
- `__tests__/meetings/meetingRoom.test.ts`
