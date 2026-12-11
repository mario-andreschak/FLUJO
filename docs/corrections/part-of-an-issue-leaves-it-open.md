# A pull request that does only part of an issue says "Refs #N" or "part of #N", and the push to main leaves that issue open

On December 11, 2026 the push to main closed #1701 and #1706 when their first
steps merged, while the rest of each plan was still being built. The push now
closes only the issues a commit finishes. "Refs #N" or "part of #N" in the
commit, or "(#N plan PR 3)" or "(#N step 2)" in its title, keeps #N open.
"Fixes #N" closes it.

Enforced by:
- `scripts/mark-issues-live.test.mjs`
- `issueRefsIn` in `scripts/mark-issues-live.mjs`
