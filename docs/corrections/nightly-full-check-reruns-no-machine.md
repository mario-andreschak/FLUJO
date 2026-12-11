# A nightly job GitHub found no machine for runs again instead of filing a failure

On Dec 10 the nightly full check on main opened #1700, "Nightly full check
fails on main", naming only the `verification` job. Nothing in FLUJO had
failed: three macOS jobs waited for a Mac until GitHub gave up ("The job was
not acquired by Runner of type hosted even after multiple attempts"), so they
never started, and `verification` failed only because they were missing. The
release supervisor had learned to tell such jobs apart the day before (#1697);
the nightly report had not, and it never ran anything again.

The nightly report now reads why each failed job failed, with the same code
the release supervisor uses (`attemptFailures` in
`scripts/github-run-watch.mjs`). When GitHub finding no machine is all that
went wrong, the report reruns the failed jobs, up to five attempts in all, and
the rerun reports itself when it ends. A job that ran and failed is still
reported at once, with the jobs that never got a machine listed apart. After
the last attempt, or when a rerun does not work, the issue says plainly that
no FLUJO code failed.

Enforced by:
- `scripts/nightly-full-check/report.test.mjs`
- `planReport` in `scripts/nightly-full-check/report.mjs`
- `attemptFailures` in `scripts/github-run-watch.mjs`
