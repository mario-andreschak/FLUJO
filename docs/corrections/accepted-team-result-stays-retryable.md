# Accepted team work stays unfinished until its result has been read

A temporary failure while FLUJO reads accepted work from a team board must not
turn that work into an empty finished answer. The team stays working, and the
regular team sweep reads the accepted result again.

Enforced by:
- `__tests__/ultrateam/teamRunner.test.ts`
- `finish` in `src/backend/services/ultrateam/teamRunner.ts`
