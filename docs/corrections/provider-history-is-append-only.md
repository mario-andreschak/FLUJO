# The history sent to a provider starts every request with the exact bytes of the previous request; a tool result is bounded once when it is produced, and old messages are shortened only by an explicit compaction or an opt-in setting, never as a routine step of each turn

Per-turn shortening of old tool results moved the start of the request on every tool round, so the provider re-wrote its prompt cache at the cache-write price. Two real Opus runs (an issue-fix agent with one process node) paid about half of their cost for such re-writes. The tool result limit is on by default for the same reason: it bounds a result once, before it enters the history.

Enforced by:
- `__tests__/model/wireHistoryAppendOnly.test.ts` (fourteen tool rounds through `ModelHandler`; request N must start with the messages of request N-1)
- `historyWireAging` in `src/backend/execution/flow/handlers/modelHandlerSettings.ts`
