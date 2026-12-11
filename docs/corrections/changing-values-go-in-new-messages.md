# A value that changes during a chat goes on a new message, never into the system prompt or an old message

The system prompt is frozen per chat and step and the tool list is kept byte for
byte, so the AI provider's prompt cache keeps every repeat cheap (#89, #249). The
per-turn "[System update]" messages were removed in #1335 because they changed
earlier text on every turn. So the time a message arrived (#1701) is written once,
saved on that message as `clock`, and sent after its text on every request: request
N still starts with request N-1. A time line is never put on resent history, which
was not sent now, and never on a tool result. A tool timeout says the outcome is
unknown, because the server may have finished the work before it was asked to stop.
The tool budget in its last tenth is a suffix written once on that round's last tool
result, never a message of its own, which isolated and latest-message steps would drop.

Enforced by:
- `__tests__/flow/clockedHistoryAppendOnly.test.ts`
- `__tests__/flow/messageClock.test.ts`
- `__tests__/mcp/callToolTimeout.test.ts`
- `__tests__/flow/toolRoundNotice.test.ts`
- `stampTurnClock` in `src/backend/execution/flow/messageClock.ts`
- `toolTimeoutMessage` in `src/backend/services/mcp/toolTimeout.ts`
