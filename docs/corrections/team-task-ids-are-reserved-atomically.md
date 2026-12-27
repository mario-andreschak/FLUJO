# Concurrent team task requests reserve different task ids

Each Add task operation reserves its board task id in the team's serialized
record change. The reservation considers both board tasks and other saved
operations, so two people adding the same words keep both deliberate tasks.

Enforced by:
- `__tests__/ultrateam/teamTasksRealBoard.test.ts`
- `addUltrateamTask` in `src/backend/services/ultrateam/teamMembers.ts`
