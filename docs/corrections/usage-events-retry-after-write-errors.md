# Usage events retry after write errors

Recording stays out of the way of a run: a record goes straight into its day with one write. Only a storage failure keeps the event in a durable batch spool, reloads it after restart, and marks totals incomplete until storage recovers. A late record never makes the folder of a workspace again that is gone for good.

Enforced by:
- `__tests__/backend/statistics/statistics.test.ts`
- `__tests__/frontend/components/usage/UsagePage.test.tsx`
