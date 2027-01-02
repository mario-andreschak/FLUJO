# A start of an app gets only its name and reads the saved settings itself

Everybody who wants an app while it starts gets what that start found. A start that was given settings read earlier could
therefore end two changes with an app that did not run: the second change was saved and then waited for the start of the
first. The same happened when FLUJO tried a broken app again in the moment somebody repaired it.

`connectServer` takes a name and nothing else. It reads the settings after the start is known to everybody, so a later
change either is in them or ends that start and begins a new one.

Enforced by:
- the type of `connectServer` in `src/backend/services/mcp/index.ts`
- `__tests__/mcp/unfinishedStart.test.ts`
