# A step offers each tool name once

When Claude learned a tool with `register_tools` from a server that also has
resources, the next step listed `list_mcp_resources` twice: once from the
step's own servers and once from the learned server. The Claude API refused
the whole request ("Tool names must be unique"), so a Quick Chat with Claude
stopped after its second tool call (found by the real check for #1954).
Learned tools now skip names the step already has, and the tool list sent to
any model keeps only the first definition of each name.

Enforced by:
- `__tests__/flow/learnedTools.test.ts`
- `__tests__/model/toolOrdering.test.ts`
- `uniqueToolNames` in `src/backend/execution/flow/handlers/ToolHandler.ts`

Verified by:
- `scripts/fleet-use-model-real.mjs` (Claude Haiku on the other machine reads a marker file through its filesystem tools)
