# A new version is fetched beside the running one and started by its launcher, and a version that does not start makes way for the one before

The in-app update of Git copies replaced the files of the running FLUJO, so a
file Windows held open, a full disk or a lost connection could leave nothing
that starts. Every other installation was only told a command.

A renewal now goes into its own folder below `versions/` in the data folder.
`versions/start.json` names the version to start, and the launcher that
installed FLUJO starts it, waits for its first answer and otherwise starts the
one before. Nothing that is in use is written to or removed: FLUJO removes only
folders it made itself, and none that another FLUJO on the same data runs from or
is filling. Which FLUJO runs never depends on whether the disk takes the choice,
and what a person installs themselves always wins. A Git copy that is not
certainly unchanged official source is only told the command.

Enforced by:
- `scripts/keeper.test.mjs`
- `__tests__/newVersions/newVersions.test.ts`
- `versionToStart` in `bin/versions.mjs`
- `fetchBeside` in `src/backend/services/newVersions/fetchBeside.ts`
