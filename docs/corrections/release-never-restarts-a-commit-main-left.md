# A release never starts another run for a commit main has already left

Releasing 3.49.1 on Dec 8, 2026, two merges landed while the release was starting
the run for the commit it had followed. GitHub starts a dispatched run at main's
newest commit, so each run started at the wrong commit and refused to release.
The release looked for runs by the old commit, never saw them, and kept starting
runs for that same old commit (four failed runs).

`dispatchRelease` now finds the run by its title and says main moved.
`startReleaseRun` reads main again before every retry and follows main's new
head by `followDecision`'s rules. Each move counts against the follow budget.

Enforced by:
- `scripts/release-github.test.mjs`
- `startReleaseRun` in `scripts/release-github.mjs`
