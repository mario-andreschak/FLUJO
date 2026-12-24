# Work ends when it finishes, the person stops it, or unchanged calls and results prove a real circle, never because a hidden count or clock ran out

Long chats, helpers, provider requests, tool calls and scripts can make useful
progress for hours or days. A fixed retry count, turn count or wall clock made
healthy work disappear even though the machine, provider and person still
allowed it. Temporary failures now wait with growing pauses, active work keeps
going, and only a whole round that comes back unchanged is a circle. An open
request ends on its own only when the other side gives no sign of life.

Enforced by:
- `__tests__/flow/backgroundChildJob.test.ts`
- `__tests__/flow/runPassGuard.test.ts`
- `__tests__/flow/retryAfterBusy.test.ts`
- `__tests__/flow/codeModeSandbox.test.ts`
- `__tests__/flow/workflowEngine.test.ts`
- `__tests__/mcp/serverSignOfLife.test.ts`
- `__tests__/model/antigravityAcpPool.test.ts`
