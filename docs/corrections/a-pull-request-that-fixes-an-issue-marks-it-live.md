# Every issue a merged pull request fixes is marked live, wherever the pull request says so and whatever status the issue had

On December 22, 2026 PR #1991 said "Fixes #1936" and "Fixes #1937" in its
description. GitHub closed both issues, but the push to main never marked them
"status: LIVE": it only took issue numbers from commit titles, and the title of
the merge commit names only the pull request. Both issues also had "status:
TEST SUCCESS", which the push did not count as an earlier status, so it would
have left them alone even if it had found them.

The push now takes every issue a merged pull request of this repository
finishes: "Fixes #N", "Closes #N" or "Resolves #N" in a commit message or in
the pull request's title or description, and every issue GitHub itself closes
with the pull request, including one linked to it by hand. Each gets "status:
LIVE", loses its earlier stage (IN PLANNING, PLANNED, IN WORK, TESTING, LOCAL
COMMIT, TEST SUCCESS or TEST FAIL) and is closed. AWAITING TEST, MANUAL TESTING
REQUIRED and BLOCKED stay, because they can still be true of a live issue. A
plain "(#N)" in a commit title still finishes #N only once work on it has
begun. "Refs #N", "part of #N" and a plain "#N" anywhere else do not finish
an issue, and pull requests of other repositories and their issues are never
marked.

Enforced by:
- `scripts/mark-issues-live.test.mjs`
- `markIssuesLive` in `scripts/mark-issues-live.mjs`
