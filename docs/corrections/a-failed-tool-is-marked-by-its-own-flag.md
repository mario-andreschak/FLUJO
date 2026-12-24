# A tool result says by its own flag that the tool failed; its text is never read for that

A tool that failed with an answer in plain text got a green tick, because the
saved message held only the text. Every way a tool can run (FLUJO's own loop,
Claude Code, Codex, Antigravity, a model on another machine, an app's own
tools, a refused or cut-off call) now sets `toolFailed` on the saved message
from the error flag of the tool or the failed call. The mark is for people: it
never goes to the AI.

Enforced by:
- `__tests__/flow/processToolCallsCapture.test.ts`
- `__tests__/model/claudeCallerTools.test.ts`
- `__tests__/model/codexAdapter.test.ts`
- `__tests__/model/antigravityCliAdapter.test.ts`
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/chat/applyApprovalDecision.test.ts`
- `__tests__/flow/buildNodeContext.test.ts` (the mark stays out of the request)
