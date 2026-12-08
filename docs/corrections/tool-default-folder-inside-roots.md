# A bash or filesystem call that names no working folder starts inside the folders it may use, and the folders FLUJO sends with one call can only narrow them

The default used to be FLUJO's data folder without checking it against the
roots, so with roots that list only project folders every call without `cwd`
failed (#1494). Folder access "Auto" (#1492) sends a project chat's folders
with each call; a forged or stale list must never widen access.

Enforced by:
- `__tests__/mcp/bashDefaultCwd.test.ts`
- `workingBaseDir` in `mcp-servers/shared/src/index.ts`
- `narrowToCallRoots` in `mcp-servers/shared/src/index.ts`
