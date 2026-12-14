# The release's last step reruns a failed image or installer run instead of failing

A failed image or installer run (5 of 18 installer runs on tags failed their
first try) used to end the release until someone reran it by hand and resumed.
The last step now follows both runs together under one deadline inside its
job limit and reruns either one's failed jobs once, only when they failed on a
passing glitch and were never rerun before; a real failure ends the step at
once and names what is red (#1823). It does not rerun a run a person cancelled, start or rerun any run while the
`release-hold` switch is on, or rerun an image run that stopped on an
unsigned image an earlier try pushed. Its writes wait out rate limits.

Enforced by:
- `scripts/github-run-watch.test.mjs`
- `scripts/npm-release.test.mjs`
- `followRunToSuccess` in `scripts/github-run-watch.mjs`
