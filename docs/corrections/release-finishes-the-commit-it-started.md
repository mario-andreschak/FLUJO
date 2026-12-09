# A started release finishes the commit it started with, even when main moves on

Until 3.49.4, every release step before the npm upload refused as soon as
another pull request merged into main ("Official main moved away from this
release"), so agents had to hold merges and someone had to start the release
again. The release run's commit is fixed when it starts, and its own check
run already proves it, so every step now asks only that main still contains
that commit. A rewritten main still stops the release.

Enforced by:
- `scripts/npm-release.test.mjs`
- `assertMainContains` in `scripts/npm-release.mjs`
- `runReleasePhase` in `scripts/npm-release.mjs`
