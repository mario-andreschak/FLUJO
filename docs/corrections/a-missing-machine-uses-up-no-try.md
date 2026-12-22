# An attempt that only lacked a machine at GitHub uses up no try

On Dec 22 the release supervisor gave up on 3.51.3. Its full check (run
51117618982) had been tried three times, but only the first attempt had a
failed test. In the second and third, GitHub had no Mac free ("The job was not
acquired by Runner of type hosted even after multiple attempts"), so no FLUJO
code failed. The supervisor counted every attempt. The nightly report (#1700)
and the note about reruns (#1697) already knew the difference; the rule that
decides whether to go on did not.

Whatever repeats a run counts only attempts in which a job ran and failed. It
asks `triesUsedUp` instead of comparing the attempt number, and waits until
`machineRetryAt` before it asks GitHub for a machine again. The supervisor
does this for the release run, the full checks, the release evidence, the
sweep and the desktop apps, the last step of a release for the image and the installer, and
the gate before publishing for main's check. GitHub giving up on a machine is
never read as a person's cancel. The wait ends when a machine comes free, when
a newer release supersedes this one, or when GitHub allows no more reruns. The
release issue then gives the command that starts a full check or Scorecard
afresh; how to finish a release run is a person's decision.

A wait never hides a red job: what is said about it is limited to that one
attempt, and a waiting job that really failed before is named with its
attempts (`failedBefore`).

Enforced by:
- `scripts/release-supervisor.test.mjs`, with the three real attempts
- `scripts/github-run-watch.test.mjs`
- `scripts/npm-release.test.mjs`
- `scripts/require-release-verification.test.mjs`
- `scripts/desktop-app-report.test.mjs`
- `triesUsedUp` in `scripts/github-run-watch.mjs`
