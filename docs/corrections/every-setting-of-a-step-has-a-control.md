# Every saved setting can be seen and changed in the browser

When the editor was rebuilt, "a fixed list of jobs", "one job for each entry",
"several agents" and what happens when one of them fails lost their controls,
although runs went on using them. Two agents looked the same and behaved
differently. The same held for AIs, apps and automations that a file or a
program had written.

Each area has a table that says where a person finds every saved field:
`stepFields.ts`, `agentFields.ts`, `modelFields.ts`, `appFields.ts`,
`automationFields.ts` and `machineFields.ts`. A new field in the types needs a
line there: `own` with a control that is named in `useHasControl`, an editor, or
`kept` when only FLUJO writes it. What no table knows is still listed under
"Everything else". What changes how steps work together also gets a mark on the
map in `stepMarks`.

Enforced by:
- `__tests__/frontend/agents/everySettingHasAControl.test.ts`
- `__tests__/frontend/agents/allSettings.test.tsx`
- `__tests__/frontend/agents/stepValues.test.ts`
