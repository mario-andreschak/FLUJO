# Nobody can choose an inner part of an agent with memory

An agent with memory is made of saved agents that work only through it. An automation
for "Rosa Core" looked fine and worked without Rosa's memory. A list to choose from
takes its agents from `agentsToChoose` in `src/shared/utils/agentsToChoose.ts`;
`distinctFlowNames`, which names them, does not compile with others. The server gives
the work of a part to its agent, so a saved id never leads around this rule.

Enforced by:
- `src/shared/utils/agentsToChoose.ts`
- `__tests__/scheduler/innerParts.test.ts`
- `__tests__/frontend/automations/automationsPage.test.tsx`
