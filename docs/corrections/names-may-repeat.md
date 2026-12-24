# Agents, AI models, apps, teams and workspaces may have the same name: FLUJO tells them apart by their id and never refuses a name

A person's name is a label. Where another program or a saved agent uses a name
as an address, FLUJO keeps a second, unique one and adds `-2`, `-3` to it
without asking (`freeName`). A list with equal names adds what tells them
apart, such as the provider, the folder or the people (`distinctNames`).
When an AI or a program names one of several equal ones, FLUJO asks which one
instead of taking the first (`meantBy`). A name for programs, once given, stays
through a restart, a delete of the others and a restored backup.

Enforced by:
- `__tests__/shared/distinctNames.test.ts`
- `__tests__/flow/equalFlowNames.test.ts`
- `__tests__/model/generateChatCompletion.test.ts`
- `__tests__/mcp/mcpRestApi.test.ts`
- `__tests__/workspace/pathSafety.test.ts`
- `__tests__/workspace/workspaceListRoute.test.ts`
- `__tests__/frontend/components/FlowDeleteDialog.test.tsx`
- `freeName` in `src/shared/apiNames.ts`
- `meantBy` in `src/shared/apiNames.ts`
- `distinctNames` in `src/utils/shared/distinctNames.ts`
