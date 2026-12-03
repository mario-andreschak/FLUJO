# The production build's file tracer skips git data and checkouts nested in the project

Agent worktrees under `.claude/worktrees` are full checkouts. Next's file
tracer walked all of them (881k directory reads on one Windows machine) and
`npm run build` ran out of heap. A bigger heap only hides that; the tracer
must not see those folders.

Enforced by:
- `scripts/exclude-workspaces-from-next-glob.test.mjs`
- `isGitDataOrNestedCheckout` in `scripts/exclude-workspaces-from-next-glob.cjs`
