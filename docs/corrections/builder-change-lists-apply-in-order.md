# The agent builder applies its node and edge changes in the order written

From xyflow 13 on, one changeset lets a remove win over an add with the same
id. The builder redraws an edge by removing it and adding its twin under the
same id in one list, so handing that list to a single changeset made the
redrawn connection vanish. The builder keeps plain change lists and applies
them with `applyNodeChangeList` / `applyEdgeChangeList`, which split the list
wherever a removed id is added again.

Enforced by:
- `__tests__/flow/applyChangeList.test.ts`
- `applyEdgeChangeList` in `src/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/applyChangeList.ts`
