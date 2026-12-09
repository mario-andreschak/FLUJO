# A brief GitHub error never decides a release

Releasing 3.49.2 on Dec 8, 2026, one HTTP 502 from GitHub inside
`gh run watch` failed the release while main's checks were still running and
healthy. `gh run watch --exit-status` fails both when the watched run fails and
when one of its own reads fails, and the release treated both the same.

A release waits on other runs through `watchRunToSuccess`: when the watch
fails, the watched run's own status and result decide. A run still going is
watched again until the deadline; only a run that really failed, the deadline
or a GitHub login error stops the release. Reads from GitHub go through
`readGitHub`, which retries server errors, timeouts and dropped connections
with growing pauses; while a run is being watched, only the watch deadline
bounds those retries. gh is a Go program, so its network errors read
"connection refused" or "no such host", not Node error codes.

Later in the same release npm took 20 minutes to show the accepted flujo-ai@3.49.2, and the 15-minute registry check failed it. Once npm accepts an upload, the release waits for it in hours (`PUBLISHED_VISIBILITY_TIMEOUT_MS`), within the publish job's time limit.

Enforced by:
- `scripts/github-run-watch.test.mjs`
- `scripts/require-release-verification.test.mjs`
- `scripts/npm-release.test.mjs`
- `watchRunToSuccess` in `scripts/github-run-watch.mjs`
