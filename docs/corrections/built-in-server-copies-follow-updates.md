# Built-in server copies nobody edited follow FLUJO updates, and FLUJO trusts only servers that say they limit each call

Each workspace runs the built-in bash and filesystem servers from its own copy.
That copy was never updated, so Folder access "Auto" (#1492) and the default
folder fix (#1494) never reached existing workspaces, and FLUJO gave their old
code the whole computer. A copy nobody edited is now swapped for a newer installed
version at start (locked, journaled, never back and forth); under "Auto" only
a server that declares `io.flujo/call-folders` gets the whole computer. A check with a fresh workspace
cannot show this: test with an old copy.

Enforced by:
- `__tests__/workspace/shippedWorkspacePackages.test.ts`
- `__tests__/mcp/roots.test.ts`
- `__tests__/mcp/folderAccessShares.test.ts`
