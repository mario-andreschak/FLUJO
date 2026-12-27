# A chat read error never ends a Human step

Only a successful read that proves the step ended may repair its list entry as
finished. A temporary storage error leaves the waiting entry unchanged.

Enforced by:
- `__tests__/api/humanTasksRoute.test.ts`
- `repairEntry` in `src/backend/services/humanTasks/humanTaskSweep.ts`
- `GET_handler` in `src/app/api/human-tasks/route.ts`
