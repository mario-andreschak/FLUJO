# Waits longer than about 24 days are cut into several timers

Node starts a timer at once when its wait is longer than 2,147,483,647 ms. A longer wait, such as the 30 days of the trash, waits as long as a timer can and then looks again how much time is left.

Enforced by:
- `__tests__/flow/conversationTrash.test.ts`
