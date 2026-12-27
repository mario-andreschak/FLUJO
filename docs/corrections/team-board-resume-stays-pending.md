# A team board resume stays pending until the board accepts it

Changing the saved team from paused to working is only the first half of
Continue. The durable resume marker is cleared only after FACTORY resumes the
board, and a later team sweep retries a transient failure.

Enforced by:
- `__tests__/ultrateam/teamRunner.test.ts`
- `letTeamGoOn` in `src/backend/services/ultrateam/teamRunner.ts`
- `sweepUltrateams` in `src/backend/services/ultrateam/teamRunner.ts`
