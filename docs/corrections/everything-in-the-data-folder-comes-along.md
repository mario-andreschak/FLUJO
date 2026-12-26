# Everything FLUJO keeps in its data folder comes along into another one

Whoever chose another folder for the data found an empty FLUJO. Now the data
comes along, and `DATA_PARTS` in `bin/take-along.mjs` names what that is: the
folder can also hold the program itself or other things of the person. A new
folder or file beside `workspaces` that is missing there would stay behind
without a word.

Enforced by:
- `scripts/start-values.test.mjs` ("everything FLUJO keeps in its data folder comes along")
- `__tests__/settings/dataFolder.test.ts`
