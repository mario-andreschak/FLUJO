# A Fleet model follows the chat's "Require tool approvals" setting, and asks in that chat

The chat showed "Require tool approvals" under a Fleet model, but the run on
the other machine started with approvals off and its file and shell tools ran
without asking (review of #1954). The Fleet model now sends the chat's
setting with every turn, and the other machine waits for each tool approval
while it is on.

The real check then found that the other machine still ran the tools: a run
for another app or machine (`flujo: false`) held only the tools a step names,
never all of them when "Require tool approvals" is on. It now holds every tool
call it runs itself while that setting is on, like a chat in FLUJO does.

The person first had to open the other machine to answer. The waiting step now
comes back as an `mcp_approval_request` item and asks in the chat here, named
"<tool> · <machine>"; the answer goes back with `previous_response_id`.

Review then found that this chat's gate said yes by itself to those approvals
while the chat's own setting was off, and that the run there went on after the
approval with that FLUJO's own rights. An approval the other machine waits for
is now asked of a person (`needsPerson` in `toolApprovalGate.ts`); with nobody
to ask, the run there keeps waiting for its own chat. A run resumed after an
approval goes on for whoever started it (`runPreflight.ts`,
`decideRunApprovals`).

Enforced by:
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/responses/fleetAgent.test.ts`
- `__tests__/responses/fleetFollowRun.test.ts`
- `__tests__/responses/waitingRunApprovals.test.ts`
- `__tests__/flow/runPreflight.test.ts`
- `__tests__/flow/stepToolApproval.test.ts`
