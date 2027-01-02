# A push to main starts the nightly full check, and its last job hands the result to the report

GitHub runs this repository's schedules rarely and late. In the two days after
the nightly full check got its 02:23 UTC schedule (#1645), it ran once, 14.5
hours late, and the release supervisor's 15-minute schedule ran three times
(#1704). A change that broke a journey would again have shown up only at the
release. When the schedule did run, it was often on a commit a push had
already checked that night, so `verify-full.yml` has no schedule any more.

Every push to main now asks whether the night's full check on main has started
(`node scripts/nightly-full-check/catch-up.mjs`, run by
`close-issues-on-push.yml`). An hour after 02:23 UTC, when no full check on main
has started since then, the push starts one. It never starts one while a full
check runs on main, because the new run would cancel it, and that includes a
rerun of jobs GitHub found no machine for. A cancelled run does not count, and a
version commit leaves the start to the next push, because its release tag gets
a full check of the same commit. A full check on a release tag that started
since 02:23 UTC counts as the night's too: it checked what main held when the
release was cut, so main is not checked a second time that day. It counts for at
most a week, because only a check on main looks at the open security alerts
([rule](security-alerts-fixed-or-reasoned.md)). On a day
without a push to main nothing new needs checking.

GitHub starts no `workflow_run` follow-up for a run started with the built-in
token: the full checks the release started on v3.49.4 to v3.49.6 produced no
report runs. So such a run's last job, `nightly-report` in `verify-full.yml`,
starts `nightly-full-check-report.yml` itself, on every rerun too. The report
reads the run from GitHub, waits until it has finished, and reports only on a
full check on main. Runs the schedule or a person started still arrive by
`workflow_run`. A run passes only when its `verification` job passed, so a run
whose checks were skipped never closes the issue. The release evidence counts a
full check only when it ran on the release tag, never a nightly one on main. So
the release also starts its own whenever none ran on the tag: for 3.52.5 a
cancelled one on main at the same commit had counted as "already ran".

Enforced by:
- `scripts/nightly-full-check/catch-up.test.mjs`
- `scripts/nightly-full-check/report.test.mjs`
- `scripts/collect-release-evidence.test.mjs`
- `scripts/release-reassessment.test.mjs`
- `planCatchUp` in `scripts/nightly-full-check/catch-up.mjs`
- `finishedAttempt` in `scripts/nightly-full-check/report.mjs`
