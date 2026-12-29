# The jobs of a run are read from GitHub in small groups

GitHub works ten seconds on an answer and then gives up with "502". A full
check has more than sixty jobs, and a repeated one lists them several times.
On a slow evening every request for a hundred of them ended that way, so the
release of 3.52.0 stopped twice after ten minutes of trying again.

- Scripts list the jobs of a run with `jobsOf` or `attemptJobs`, which ask for
  thirty at a time. That took GitHub half of its ten seconds that evening.
- Trying again helps against a bad moment, not against a question that is too
  big. When the same request fails every time, ask for less at once.

Enforced by:
- `scripts/github-run-watch.test.mjs`
- `jobsOf` in `scripts/github-run-watch.mjs`
