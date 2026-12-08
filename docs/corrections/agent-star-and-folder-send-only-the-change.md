# Starring or filing an agent sends only that change, never the whole agent

The Agents page starred an agent or moved it to a folder by sending the whole
agent back as the page last loaded it, so changes saved in another tab since
then were overwritten (#1555). Use `flowService.setFlowLabels` (PATCH
`/api/flow/{id}`): it applies the star or folder to the agent as it is in its
file, under the save lock, and returns the saved agent to show. A whole-agent
save (PUT) keeps the stored star and folder, so an editor holding an older copy
cannot undo one either.

Enforced by:
- `__tests__/frontend/components/FlowLabelsSave.test.tsx`
- `__tests__/flow/flowRestApi.test.ts`
- `setFlowLabels` in `src/backend/services/flow/flowLabels.ts`
