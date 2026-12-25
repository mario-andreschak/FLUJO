# The release supervisor never depends on GitHub's schedule to wake up

GitHub ran the supervisor's 15-minute schedule not once in two and a half
hours on Dec 9, and a rerun started with the built-in token starts no
`workflow_run` follow-ups. After 3.49.5's second failure the supervisor said
"its next rerun is in 15 min", and nothing woke it (#1684).

- Every release workflow ends with a "Wake the release supervisor" job that
  starts it and never fails.
- While a release is in flight, each supervisor run starts the next one when
  the next step is due, at least every 15 minutes, and steps aside for a newer
  run (`nextWake`).
- Nothing keeps a machine asleep for something only a person or a newer version
  can end: a full check that failed for a real reason, or a hold. The next push
  to main, a check run again by hand, or lifting the hold
  (`release-hold-lifted.yml`) starts it.
- Every push to main starts it again, and opens one assigned issue, when no
  run ended for 45 minutes while a release was in flight
  (`checkSupervisorAwake`).
- A run cancelled before anything ran still counts as no run, although its
  wake-up job ran (`jobStarted`).

Enforced by:
- `scripts/release-supervisor.test.mjs`
- `nextWake` in `scripts/release-supervisor.mjs`
- `checkSupervisorAwake` in `scripts/release-supervisor.mjs`
- `jobStarted` in `scripts/release-github.mjs`
