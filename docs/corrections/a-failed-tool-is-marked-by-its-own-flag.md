# A saved tool result says by its own flag that the tool failed

A tool that failed with an answer in plain text got a green tick, because the
saved message held only the text. Every way a tool can run (FLUJO's own loop,
Claude Code, Codex, Antigravity, a model on another machine, an app's own
tools, a refused or cut-off call) now sets `toolFailed` on the saved message
from the error flag of the tool or the failed call. The mark is for people: it
never goes to the AI. `isFailedToolResult` reads it, and looks at the words only
because results of older versions have nothing else.

Enforced by:
- `__tests__/flow/processToolCallsCapture.test.ts`
- `__tests__/model/claudeCallerTools.test.ts`
- `__tests__/model/codexAdapter.test.ts`
- `__tests__/model/antigravityCliAdapter.test.ts`
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/flow/callerToolsInRuns.test.ts` (a failed tool of an outside app, with its picture)
- `__tests__/chat/applyApprovalDecision.test.ts`
- `__tests__/frontend/chat/talk/turns.test.ts` (what a person sees)
- `__tests__/flow/buildNodeContext.test.ts` (the mark stays out of the request)
