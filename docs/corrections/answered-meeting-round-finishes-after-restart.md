# A meeting round with every answer finishes after a restart

A missing round-completed event does not mean that the round is incomplete. When
every eligible participant answer is already in the meeting event log, restart
recovery commits those answers and finishes the round without asking anybody
again or ending the meeting with an error.

Enforced by:
- `__tests__/meetings/MeetingEngine.test.ts`
- `canFinishRound` in `src/backend/execution/meeting/MeetingEngine.ts`
