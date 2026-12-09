# The release reruns a flaky main check on its commit before it gives up

3.47.0, 3.48.0, 3.48.1, 3.49.1 and 3.49.4 each stopped because main's own
check on the release commit failed once, and a person had to rerun it and
start the release again (#1659, #1656). The release gate now reruns the
failed jobs itself, at most 3 tries in all. That covers both a check that had
already failed and the usual case, where the check is still running when the
gate starts and fails later.

- Only the npm `verify-main` gate reruns (`RELEASE_VERIFICATION_RERUNS`). The
  other gates still refuse at once.
- A cancelled check is never rerun: someone stopped it.
- An open `release-hold` issue stops every rerun, and so does a hold that
  cannot be read.
- Each rerun is written as a warning on the release run's page with the
  failed job names, because a rerun can hide a real race.

Enforced by:
- `requireSuccessfulVerification` in `scripts/require-release-verification.mjs`
- `scripts/require-release-verification.test.mjs`
