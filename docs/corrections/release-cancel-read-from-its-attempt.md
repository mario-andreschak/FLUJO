# Who cancelled a release run is read from the jobs of that attempt

GitHub's queue keeps one waiting run per group and cancels it when another
arrives; 3.49.1 had dozens of runs cancelled that way. The supervisor and
`npm run release` read such a run as cancelled by a person, so the version was
never finished. And when one job hit its time limit and a person then
cancelled the run, the run was read as timed out and rerun (#1684).

- An attempt that ran no job itself was cancelled in the queue. A first
  attempt like that counts as no run, so a new one is started; a later one is
  rerun at once, but only while no other release run waits in the queue,
  because joining the queue would cancel that one.
- A job that says "The run was canceled by @…" means a person stopped the
  run, even when another job hit its time limit first. Such a run is never
  rerun.

Enforced by:
- `scripts/release-supervisor.test.mjs`
- `scripts/github-run-watch.test.mjs`
- `scripts/release-github.test.mjs`
- `attemptFacts` in `scripts/release-supervisor.mjs`
- `hitTimeLimit` in `scripts/github-run-watch.mjs`
