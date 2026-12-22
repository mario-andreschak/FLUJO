# Who cancelled a release run is read from the jobs of that attempt

GitHub's queue keeps one waiting run per group and cancels it when another
arrives; 3.49.1 had dozens of runs cancelled that way. The supervisor and
`npm run release` read such a run as cancelled by a person, so the version was
never finished. And when one job hit its time limit and a person then
cancelled the run, the run was read as timed out and rerun (#1684).

- An attempt that ran no job itself was cancelled in the queue. A first
  attempt like that counts as no run, so a new one is started; a later one is
  rerun at once.
- No release run is started or rerun while another waits in the queue, and at
  most one per tick, because joining the queue cancels the one waiting there.
  `npm run release` reads every run of the version that is still going, so
  many cancelled ones never hide it.
- A job that says "The run was canceled by @…" means a person stopped the
  run, even when another job hit its time limit first. Such a run is never
  rerun.

Enforced by:
- `scripts/release-supervisor.test.mjs`
- `scripts/github-run-watch.test.mjs`
- `scripts/release-github.test.mjs`
- `attemptFacts` in `scripts/release-supervisor.mjs`
- `stoppedByGitHub` in `scripts/github-run-watch.mjs`
