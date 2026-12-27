# A deleted chat pauses its team until the chat is restored or removed for good

A team belongs to its chat. Deleting the chat must stop its paid work without
discarding the team board, because the chat can be restored for 30 days. A
restore lets only teams paused by deletion go on. An answer accepted after the
move stays in the team outbox until the chat is restored. Removing the chat from
trash for good removes its team records and board too.

Enforced by:
- `__tests__/ultrateam/teamRunner.test.ts`
- `__tests__/ultrateam/chatDelivery.test.ts`
- `holdTeamsOfDeletedChat` in `src/backend/services/ultrateam/teamRunner.ts`
- `resumeTeamsOfRestoredChat` in `src/backend/services/ultrateam/teamRunner.ts`
- `deleteUltrateamsOfChat` in `src/backend/services/ultrateam/teamRunner.ts`
- `deliverNow` in `src/backend/services/ultrateam/chatDelivery.ts`
