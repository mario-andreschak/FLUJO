# Every tool call of Claude Code ends with its own answer in FLUJO, also when Claude Code changes its arguments or answers it itself

FLUJO used to find the call a tool handler runs for by its arguments. Claude Code
checks the arguments against the tool's schema first: it drops fields the tool
does not know and fills in defaults, so the arguments no longer matched and the
whole run failed. It also answers a call with wrong arguments itself, without
asking FLUJO, and that answer was never written down. The handler now gets the
call's own id from Claude Code (`claudecode/toolUseId`), and an answer that only
Claude Code's messages hold is taken from there. A call nobody answered is
written down as not known when the turn ends (see
[a finished answer always counts](a-finished-answer-always-counts.md)).

Enforced by:
- `__tests__/model/claudeSubscriptionSdkBoundary.test.ts`
- `__tests__/model/claudeCodeStandIn.test.ts`
- `claudeToolUseId` in `src/backend/services/model/adapters/claudeSubscriptionAdapter.ts`
