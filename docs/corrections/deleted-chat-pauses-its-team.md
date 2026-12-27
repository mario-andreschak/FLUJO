# A deleted chat pauses its team until the chat is restored or removed for good

A team belongs to its chat. Deleting the chat must stop its paid work without
discarding the team board, because the chat can be restored for 30 days. A
restore lets only teams paused by deletion go on. Removing the chat from trash
for good removes its team records and board too.

Enforced by:
- `__tests__/ultrateam/teamRunner.test.ts`
- `holdTeamsOfDeletedChat` in `src/backend/services/ultrateam/teamRunner.ts`
- `resumeTeamsOfRestoredChat` in `src/backend/services/ultrateam/teamRunner.ts`
- `deleteUltrateamsOfChat` in `src/backend/services/ultrateam/teamRunner.ts`
