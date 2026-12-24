# The desktop apps are built while the installer is checked, and attached once the release exists

The desktop apps started only after the installer run had made the GitHub
release, so people got them about an hour later than needed. The release run now
starts `desktop-app.yml` on the tag together with the installer and the image.
Before it attaches anything it waits for the release
(`scripts/wait-for-github-release.mjs`), longer than the installer run can take.

The release never waits for the apps and never fails because of them. When the
installer run fails first, the built apps are kept, and the release supervisor
attaches them after the installer run passed. It also starts the apps when the
release run could not.

Enforced by:
- `scripts/wait-for-github-release.test.mjs`
- `scripts/npm-release.test.mjs`
- `scripts/release-supervisor.test.mjs`
- `scripts/desktop-app-report.test.mjs`
