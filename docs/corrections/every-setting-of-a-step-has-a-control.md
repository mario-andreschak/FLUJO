# Every setting of a step that the engine reads can be chosen in the editor and seen on the map

When the editor was rebuilt, "a fixed list of jobs", "one job for each entry",
"several agents" and what happens when one of them fails lost their controls,
although runs went on using them. Others were hidden in a closed part as plain
lists. A person could no longer see or change what the agent really does.

A new setting in `src/backend/execution/flow/types.ts` gets a control in
`src/frontend/components/Agents/steps/forms`, or a line in the test that says
why no person chooses it. What changes how the steps work together also gets a
mark on the map in `stepMarks`.

Enforced by:
- `__tests__/frontend/agents/everySettingHasAControl.test.ts`
- `__tests__/frontend/agents/stepValues.test.ts`
