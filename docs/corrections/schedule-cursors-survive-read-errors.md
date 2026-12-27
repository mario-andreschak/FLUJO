# Schedule cursors survive temporary read errors

Only an absent state file means a schedule has no cursor. Other read and parse errors must not turn a missed start into a new baseline.

Enforced by:
- `__tests__/scheduler/stateDurability.test.ts`
