# The installer run is started only by finalize, and every job of it ends well inside finalize's wait

Releasing 3.49.1, pushing the tag `v3.49.1` started an installer run of its own
next to the one finalize dispatched, and a person had to cancel one. Four
installer jobs had no time limit, so a hung Windows job could run for GitHub's
six hours, longer than finalize waits for it.

`installer.yml` starts only on `workflow_dispatch`; finalize dispatches it on
the tag. Every job has `timeout-minutes`, and the longest chain of jobs ends at
least half an hour before finalize's wait and its job limit. Installing Pester,
Inno Setup and the WinGet client is tried three times with 30 and 60 second
pauses.

An older version finished after a newer one was tagged never becomes GitHub's
latest release: the publish job passes `make_latest: false` to the release
step when a newer `v*` tag exists (`isNewestRelease`), just as npm's and the
image's `latest` never go back.

Enforced by:
- `scripts/installer-release.test.mjs` (every installer job has a time limit, the longest job chain fits inside the finalize child wait, and only an explicit dispatch starts the workflow; an older version finished after a newer tag never becomes the latest GitHub release)
- `isNewestRelease` in `scripts/installer-release.mjs`
