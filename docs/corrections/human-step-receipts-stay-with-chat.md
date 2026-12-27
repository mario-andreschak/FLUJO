# Human step receipts stay recoverable for as long as their chat

Whoever sends an answer again and names its chat gets the first receipt, also after later Human steps, after the list of
steps has forgotten this one (7 days) and after a restart. The chat keeps every receipt; the list stays small.

Enforced by:
- `__tests__/api/humanTasksRoute.test.ts`
- `returns the oldest receipt after more than 20 answers, seven-day cleanup, and restart` in `__tests__/api/humanTasksRoute.test.ts`
