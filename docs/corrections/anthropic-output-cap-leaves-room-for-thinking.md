# The output cap sent to Anthropic when nobody set one leaves room for the model's thinking, and a reply that ends at that cap with no answer is retried with a larger cap, never replayed unchanged

Anthropic counts thinking inside `max_tokens`. A fixed 8192 with the thinking
level on `xhigh` ended turns with no text at all (#1495, #1501), and the
identical replays each spent about 85 seconds and a full prompt before failing
again (#1497).

Enforced by:
- `__tests__/backend/services/model/adapters/maxTokens.test.ts`
- `__tests__/model/emptyCompletionGuard.test.ts`
- `anthropicDefaultMaxTokens` in `src/backend/services/model/adapters/anthropicOutputCap.ts`
