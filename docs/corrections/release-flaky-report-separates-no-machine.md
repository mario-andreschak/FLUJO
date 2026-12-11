# A job GitHub found no machine for is not reported as a possible race

On Dec 9 every macOS entry in the release-flaky issue (#1697) was a job GitHub
never started: it waited 15 to 45 minutes for a Mac, then GitHub gave up
("The job was not acquired by Runner of type hosted even after multiple
attempts"). No FLUJO code ran, yet the report said it "may hide a real race",
and listed the full check's `verification` job, which failed only because of
it.

The supervisor now reads why a job that never started was cancelled. When
GitHub says it found no machine, the job is listed apart as "GitHub had no
machine free", and the summary job it made fail is left out. A job cancelled
before it started for any other reason still counts as failed.

Enforced by:
- `scripts/release-supervisor.test.mjs`
- `attemptFailures` in `scripts/github-run-watch.mjs`, which the supervisor and the nightly report share
- `flakyNoteText` in `scripts/release-supervisor.mjs`
