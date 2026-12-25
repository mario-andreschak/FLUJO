# The files of an app go with it, and nothing of the person's does

FLUJO notes in the repository it downloads, installs or builds what it looks like then
(`rememberAsBrought`). When no saved app, no deleted one that can come back and no work
stands in the folder, `releaseServerFiles` removes it, but only when it still looks the
same (`isAsBrought`). A file, a commit or a branch the person added keeps it, and so does a
folder without that note, because FLUJO did not make it. Never decide this from the
address or the depth of a repository.

Enforced by:
- `__tests__/mcp/appInstallations.test.ts`
