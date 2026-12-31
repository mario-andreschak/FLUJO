# The full check runs its macOS rows on main and on a release tag, not on a branch

From December 20 to 23, 2026 the four macOS rows of `verify-full.yml`
(Contributor guide, Antigravity CLI, Claude Code, System key store) ran only on a
release tag, to save machine time. So a fault that only a Mac shows was found
after the version was already on npm. GitHub's standard machines cost a public
repository nothing; only a few Macs are free at a time, and that is why a branch
still leaves them out. Since December 30, 2026 the last three share one Mac (job
`desktop-systems`), and the guide runs on an Intel Mac: from December 28 to 30 GitHub
had no Mac with an Apple chip for 36 of 144 jobs, but one with an Intel chip for every
one. So a full check waits for one Mac of each kind instead of four of the scarce kind.

A release is now cut only from a main that a full check proved
(`a-release-is-cut-only-from-a-proven-main.md`), and that full check includes the
Mac rows. `macRowsMatrix` in `scripts/workflow-contract.mjs` spells the matrix,
and the contract fails when a job leaves macOS out on main or lists it for every
branch.

Enforced by:
- `macRowsMatrix` in `scripts/workflow-contract.mjs`
- `scripts/workflow-contract.test.mjs`
