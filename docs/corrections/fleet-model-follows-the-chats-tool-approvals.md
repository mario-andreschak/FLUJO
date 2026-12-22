# A Fleet model follows the chat's "Require tool approvals" setting

The chat showed "Require tool approvals" under a Fleet model, but the run on
the other machine started with approvals off and its file and shell tools ran
without asking (review of #1954). The Fleet model now sends the chat's
setting with every turn, and the other machine waits for each tool approval
in its own chat while it is on; the chat here says so and offers "Open on
<machine>".

The real check then found that the other machine still ran the tools: a run
for another app or machine (`flujo: false`) held only the tools a step names,
never all of them when "Require tool approvals" is on. It now holds every tool
call it runs itself while that setting is on, like a chat in FLUJO does.

Enforced by:
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/chat/fleetAgentRoute.test.ts`
- `__tests__/flow/stepToolApproval.test.ts`
