# A release that cannot pass ends in minutes and says what is red

On Dec 13 and 14, 2026, release runs took 2 to 26 hours and 5 of 6 failed. The
last step reran a Windows installer check that failed the same way every time
until it "concluded failure after 11 attempts", the release supervisor ran
about 150 times in 27 hours, and two release runs started 20 seconds apart.

- A failed check is rerun at most once, and only when every failed job shows a
  passing glitch (runner, machine, network). A red test or a build error is real
  and is never rerun, and neither is a job whose log cannot be read.
- The same holds for the full check and Scorecard on the release tag. They were
  rerun up to three times whatever had failed: on Dec 23 the full check of
  3.51.4 was run twice more, 54 minutes in all, to fail in the same test
  (#2004). Only passing trouble or a missing machine is run again there.
- A release run that finds another run of its version already going cancels
  itself in its first job, before any work, and the supervisor counts it as no
  run.
- Before it builds anything, the release refuses when main's check is already
  red for a real reason, and while it builds, it stops as soon as a job of the
  release commit's check fails for a real reason. The error names the tests.
- A full check that passed the same tests outvotes a red test in main's check:
  a version is cut when it passed for the same or main's newest commit, and the
  release run repeats the failed jobs once when it passed with the same code. On
  Dec 31, 2026 two tests met a slow machine, each in one of two checks of the
  same code, and 3.52.4 stood still for seven hours.
- While a release run is going, the supervisor does nothing: the run's own
  wake-up job starts it when the run ends.

Enforced by:
- `classifyJob` in `scripts/release-failure.mjs`
- `rerunCanHelp` in `scripts/release-failure.mjs`
- `scripts/release-failure.test.mjs`
- `forgiveWhatFullCheckPassed` in `scripts/release-readiness.mjs`
- `scripts/release-readiness.test.mjs`
- `scripts/release-preflight.test.mjs`
- `scripts/release-supervisor.test.mjs`
- `scripts/npm-release.test.mjs`
- `releaseGoing` in `scripts/release-supervisor.mjs`
