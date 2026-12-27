# Usage events retry after write errors

Recording stays out of the way of a run, but a temporary storage failure keeps the event queued and retries it until the same location recovers.

Enforced by:
- `__tests__/backend/statistics/statistics.test.ts`
