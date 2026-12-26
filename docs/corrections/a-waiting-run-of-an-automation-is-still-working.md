# A run of an automation that waits for an answer is still working

An automation that asked something started again every quarter of an hour, and five
chats asked the same question. A run ends when its work ends, not when it asks: until the
answer comes, the next starts wait or are left out as the person chose, and the page says
which and why. Switching off, pausing or deleting also deals with what runs: a run that
only waits ends with its question, and "Undo" brings both back.

Enforced by:
- `__tests__/scheduler/runsThatWait.test.ts`
