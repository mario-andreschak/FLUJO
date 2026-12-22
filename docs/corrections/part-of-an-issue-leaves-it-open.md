# A pull request that does only part of an issue says "Refs #N" or "part of #N", and the push to main leaves that issue open

On December 11, 2026 the push to main closed #1701 and #1706 when their first
steps merged, while the rest of each plan was still being built. The push now
closes only the issues a commit or its pull request finishes. "Refs #N" or
"part of #N" in the commit, or "(#N plan PR 3)" or "(#N step 2)" in its
title, keeps #N open. "Fixes #N" closes it.

A squash merge keeps only the pull request's title in the commit, so the push
also reads the merged pull request's description: a "Refs #N" there keeps #N
open too. That closed #1701 a second time on December 12, when PR titles
ended in a bare "(#1701)" and only their descriptions said "Refs #1701". A
pull request linked to #N by hand still finishes #N, because GitHub closes
#N when it merges. When the pull request can't be read, only "Fixes #N" in
the commit closes an issue.

Enforced by:
- `scripts/mark-issues-live.test.mjs`
- `issueRefsIn` in `scripts/mark-issues-live.mjs`
