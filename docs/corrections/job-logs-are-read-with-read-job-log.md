# Scripts read a job's log with readJobLog

Newer versions of GitHub's `gh` refuse to print a log with colour codes ("pass
--allow-escape-sequences to output it anyway"), and nearly every job log has them.
Releasing 3.51.3, the last step could not read why the image run failed, so it
took a passing registry hiccup for a real failure and left the version without its
image. The release supervisor swallowed the same refusal without a word.

`readJobLog` gives gh the option only when gh asks for it, because older versions
do not know it, and removes the colour codes, so a coloured test failure is still
recognised as one. When a log cannot be read, the failure's description says so and
why. What failed is looked for in the 60 lines before the last error, not in the last
60 lines of the log: 85 lines of cleanup followed the lost upload of 3.51.3.

Enforced by:
- `scripts/github-run-watch.test.mjs` (both kinds of gh; no other script or workflow reads a job log itself)
- `scripts/release-failure.test.mjs`
- `readJobLog` in `scripts/github-run-watch.mjs`
