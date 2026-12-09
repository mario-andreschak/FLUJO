# Every check run on main finishes, even when main moves on

The `verify` workflow put every push to main into one waiting group that
cancelled the older run. 21 of 40 main checks were cut short that way,
including the version commits of 3.49.1 and 3.49.2. A release needs a finished
check on its exact commit, so it had to wait for main to stand still, and
sessions were asked to hold their merges (#1659).

Each main push and each manual run now gets its own group
(`github.head_ref || github.run_id`). A newer push to the same pull request
still replaces that pull request's older run. Switching off
`cancel-in-progress` is not enough: GitHub keeps only one waiting run per
group and drops it when a newer one queues.

Enforced by:
- `assertMainPushRunsFinish` in `scripts/required-check-workflow.mjs`
- `scripts/required-check-workflow.test.mjs`
