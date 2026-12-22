# Only the last words of the failed step say why a release failed

After 3.51.3 the release looked for passing trouble in the end of a job's whole
log. A review showed how a real failure could then pass for bad luck: "unknown
blob" from an upload that the next try had saved, a dropped connection in the
cleanup, or the release's own line "rerun once: … (passing glitch: unknown
blob)" read back from its log.

- The log is cut to the step that failed first, by that step's times.
- A command's error output stays out of the log until the command has failed for
  good, and each new try is one line that says so (`runReleaseCommand`,
  `retryHiccups`). Lines about trouble the step got past do not count.
- What the release says about a run it follows is a verdict, not a symptom.
- A script that gives up on passing trouble says so in fixed words, so no second
  list has to know every kind of trouble (`USUALLY_PASSES`).
- GitHub's notes repeat the errors of every step, so they count only for a lost
  machine.
- A connection refused by the machine itself is the tested app being down.

Enforced by:
- `scripts/release-failure.test.mjs`
- `scripts/image-release.test.mjs`
- `scripts/npm-release.test.mjs` (the supervisor reads from the log of finalize what is really red)
- `classifyJob` in `scripts/release-failure.mjs`
- `runReleaseCommand` in `scripts/npm-release.mjs`
