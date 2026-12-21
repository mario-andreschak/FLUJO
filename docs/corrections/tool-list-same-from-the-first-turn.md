# A saved chat offers `read_resource` and `list_mcp_resources` from its first turn, so storing its first result never changes the tool list

A changed tool list breaks the provider's prompt cache and makes Claude, Codex
and Antigravity start a fresh CLI session, which re-sends the whole
conversation once. Since the context fold of #1877 stores folded turns as a run
resource, every saved chat can store one, not only steps with app tools. A real
check showed a step with only a Finish hand-off gaining `read_resource` at the
fold and `list_mcp_resources` one turn later, each time starting a new session
(Claude re-sent 344k characters, Antigravity 136k).

Enforced by:
- `__tests__/flow/stableToolList.test.ts`
- `armsReadResourceAtPrep` in `src/backend/execution/flow/nodes/ProcessNode.ts`
