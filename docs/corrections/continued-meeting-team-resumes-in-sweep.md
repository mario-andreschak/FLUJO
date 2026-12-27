# A continued meeting heals a team that is still paused

Continue may succeed while a temporary storage or board failure keeps one of its
teams paused by Stop. Every team sweep retries that resume through the meeting
control lock. A later Stop still wins, and a person-paused team stays paused.

Enforced by:
- `__tests__/meetings/meetingTeams.test.ts`
- `sweepUltrateams` in `src/backend/services/ultrateam/teamRunner.ts`
