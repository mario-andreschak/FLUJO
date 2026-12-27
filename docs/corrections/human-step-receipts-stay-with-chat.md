# Human step receipts stay recoverable for as long as their chat

An answer retry must still return its first receipt after later Human steps, index packing, and an app restart.

Enforced by:
- `__tests__/api/humanTasksRoute.test.ts`
- `returns the oldest receipt after more than 20 answers, seven-day cleanup, and restart` in `__tests__/api/humanTasksRoute.test.ts`
