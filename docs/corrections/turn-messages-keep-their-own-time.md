# Each message a model turn saves keeps the time it was recorded, never the turn's start time

The Claude subscription, Codex and Antigravity adapters once stamped every
message with the time the turn started plus 1 ms per message (#1758), so a
30-minute turn showed all its steps at its first minute, and anything that
read step times from the saved history measured 0 ms per step. A message
recorded in the same millisecond as the one before gets one millisecond more,
so the saved times stay in recording order.

Enforced by:
- `__tests__/model/recordedAt.test.ts`
- `__tests__/model/codexAdapter.test.ts`
- `__tests__/model/claudeSubscriptionBuiltinTools.test.ts`
- `__tests__/model/antigravityCliAdapter.test.ts`
- `createRecordedAt` in `src/backend/services/model/adapters/recordedAt.ts`
