# Usage events retry after write errors

Recording stays out of the way of a run, but a storage failure keeps the event in a durable batch spool, reloads it after restart, and marks totals incomplete until storage recovers.

Enforced by:
- `__tests__/backend/statistics/statistics.test.ts`
- `__tests__/frontend/components/usage/UsagePage.test.tsx`
