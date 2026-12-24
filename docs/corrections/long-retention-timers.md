# Long retention waits stay within the platform timer range

A retention period can be longer than Node's largest timer delay. Schedule the longest supported delay and check the real expiry time again instead of allowing the delay to wrap and run at once.

Enforced by:
- `__tests__/flow/conversationTrash.test.ts`
- `MAX_TIMER_DELAY_MS` in `src/backend/execution/flow/conversationTrash.ts`
