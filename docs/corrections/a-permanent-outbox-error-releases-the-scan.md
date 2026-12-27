# An outbox scan retries temporary storage errors, but repairs a permanent folder error and releases every caller waiting for the scan

Enforced by:
- `__tests__/chat/sendingIsSafe.test.ts`
