# The checks a release waits for always finish, and main's other checks queue

The `verify` workflow put every push to main into one group that cancelled the
older run. 21 of 40 main checks were cut short that way, including the version
commits of 3.49.1 and 3.49.2, so releases waited for main to stand still
(#1659). Giving every main push its own group fixed that, but then every merge
started a full 13-job check, and they piled up: on Dec 9 eight waited, and
3.49.5's own check had run 1 of its 13 jobs after an hour (#1679).

What is guaranteed now:

- A version commit's check (`Bump version to …`), every rerun of a main check and
  every manual run has a group of its own. Nothing cancels or replaces it.
- A running main check is never cancelled.
- All other main pushes share one group, so at most one of them waits. A newer
  merge replaces only the waiting one. Only main's newest commit needs a check.
- A pull request's newer push still replaces its older run. Merging or closing it
  ends its check, running or waiting: `end-closed-pull-request-checks.yml` takes
  its place in the group and needs no machine. On Dec 24 nine checks of merged
  pull requests held main back for hours.
- A cancelled run ends at once. Its last job, `verification`, used to run even
  then (`always()`), so it first waited for a machine, looked failed, and kept
  the newer run waiting. Now it is cancelled with its run (`!cancelled()`).
- A pull request's group is its number. Two forks can use the same branch name,
  and must not end each other's checks.
- No pull request can reach a main-side group. A pull request's group used to be
  its branch name, and run numbers are public, so a branch named like one used to
  take that run's group and cancel a release's check (#1685). Every main-side
  group name now holds a space (`main run 48400000000`, `main push`), which no
  branch name can contain. This holds for every pull request that leaves
  `verify.yml` as it is: a pull request runs the workflow file from its own
  branch, so one that edits the group can still join a main-side group. Such a
  change shows in its diff and fails this check.

When the release supervisor starts a release at main's newer head, that commit
is not a version commit and its waiting check can be replaced. The release
gate then starts all of its jobs again; a rerun has its own group, so it
cannot be replaced twice. See `release-reruns-a-flaky-main-check.md`.
The check plays the group through each kind of run with
`scripts/github-expression.mjs`.

Enforced by:
- `assertMainCheckConcurrency` in `scripts/required-check-workflow.mjs`
- `assertClosedPullRequestsEndTheirChecks` in `scripts/required-check-workflow.mjs`
- `scripts/required-check-workflow.test.mjs`
