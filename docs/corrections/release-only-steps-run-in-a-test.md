# The step that collects the desktop apps runs in a test, not for the first time on a release

Both Mac builds bring a `latest-mac.yml`. The step that collects the apps moved
them with one `mv`, which refuses to replace a file it has just created, even
with `-f`. Trial runs on a branch skip that step, so it ran for the first time
on release 3.50.2: every app was built and checked, and none was attached. The
test runs the workflow's own command on files named like the real ones. A step
that only a real release reaches needs such a test before it is merged.

Enforced by:
- `scripts/workflow-contract.test.mjs`
