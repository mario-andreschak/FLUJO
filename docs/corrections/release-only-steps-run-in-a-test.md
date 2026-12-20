# Steps that run only on a release run in a test first

Both Mac builds bring a `latest-mac.yml`. The step that collects the apps moved
them with one `mv`, which refuses to replace a file it has just created, even
with `-f`. Trial runs on a branch skip that step, so it ran for the first time
on release 3.50.2: every app was built and checked, and none was attached. On
3.50.3 the next such step opened an issue about a missing app although none was
missing, because `needs.*` also lists the job a release skips on purpose. The
tests run the workflow's own command on files named like the real ones, and its
own condition for every result. A step that only a real release reaches needs
such a test before it is merged.

Enforced by:
- `scripts/workflow-contract.test.mjs`
