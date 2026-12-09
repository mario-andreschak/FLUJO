# One installer build per tag

A dispatch GitHub took whose answer was lost was retried after a single check
of the run list. A run can take a while to show there, so a second installer
run could start on the same tag and replace the release's installer files.

The last step now waits as long for a run that answered with an error to show
as for one that answered fine (three minutes) before it dispatches again. Both
it and the release supervisor follow the first run nobody cancelled. The installer workflow runs one at a
time per tag, and a run whose build differs from the `flujo-setup.exe` the
release already carries stops before it attaches anything. A half-finished upload does not count. A rerun of a
failed job reuses its build, so it may attach the same bytes again.

Enforced by:
- `scripts/npm-release.test.mjs`
- `scripts/installer-release.test.mjs`
- `assertInstallerReplaceable` in `scripts/installer-release.mjs`
