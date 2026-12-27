# Retrying Add task keeps one board task

The Add task draft keeps one UUID until the server answers successfully. The
team record reserves the board task for that UUID before assigning it, and a
retry returns the reserved task instead of creating another paid piece of work.
A new draft gets a new UUID, so deliberately repeated text still makes another
task.

Enforced by:
- `__tests__/frontend/components/UltrateamTeamView.test.tsx`
- `__tests__/ultrateam/teamTasksRealBoard.test.ts`
- `addUltrateamTask` in `src/backend/services/ultrateam/teamMembers.ts`
