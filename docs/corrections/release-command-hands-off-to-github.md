# npm run release hands the release to GitHub instead of watching it for hours

Releases needed the computer awake for up to nine hours, `--resume` by hand,
`git pull --ff-only` chores, and a new run after every merge. Landing the
version pull request failed on the first GitHub rate limit, and a second
release command left a record that blocked the next one. Now the command lands
the version, starts the run and ends; the release supervisor finishes it. It
waits out rate limits, takes over a run that already exists, cuts no new
version while the current one is still being released (exit code 3, naming the
commits that wait), and drops a record another release command made stale. An
older version finished late goes to npm under `previous`, so `latest` never
moves back. Every rerun, by `--resume` or by the supervisor, waits until GitHub
shows the new attempt, so the old attempt's failure is never read as the
rerun's (seen live on 3.49.4).

Enforced by:
- `scripts/release-arguments.test.mjs`
- `scripts/release-github.test.mjs`
- `scripts/npm-release.test.mjs`
- `inFlightDecision` in `scripts/release-github.mjs`
- `rerunFailedJobs` in `scripts/github-run-watch.mjs`
