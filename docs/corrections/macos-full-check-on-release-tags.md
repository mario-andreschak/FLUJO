# The full check runs its macOS rows only on a release tag

A macOS machine costs GitHub ten times a Linux one. In the 30 days to
December 20, 2026 the four macOS rows of `verify-full.yml` (Contributor guide,
Antigravity CLI, Claude Code, System key store) used about a quarter of the
listed price of all of the repository's runner time, most of it on nightly runs
and on full checks started by hand on branches.

They now run only when the full check runs on a release tag (`refs/tags/v*`),
which is what the release evidence reads. Nights and branches run the Linux and
Windows rows. `releaseTagMatrix` in `scripts/workflow-contract.mjs` spells the
matrix, and the contract fails when a job lists macOS for every run again.

Enforced by:
- `releaseTagMatrix` in `scripts/workflow-contract.mjs`
- `scripts/workflow-contract.test.mjs`
