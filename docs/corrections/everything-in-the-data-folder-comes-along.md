# Everything FLUJO keeps in its data folder comes along into another one

Whoever chose another folder for the data found an empty FLUJO. Now the data
comes along, and `DATA_PARTS` in `bin/take-along.mjs` names what that is: the
folder can also hold the program itself or other things of the person. A new
folder or file beside `workspaces` that is missing there would stay behind
without a word. Each folder is as closed to other people as it was: apps do not
start in one that was opened.

Enforced by:
- `scripts/start-values.test.mjs` ("everything FLUJO keeps in its data folder comes along")
- `__tests__/settings/dataFolder.test.ts`
- `__tests__/workspace/mcpRuntimeHomeIsolation.test.ts` ("starts an app also where the data was taken along to")
