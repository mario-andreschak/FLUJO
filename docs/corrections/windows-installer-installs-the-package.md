# The Windows installer installs the ready-made package and keeps every user file of an earlier install

`flujo-setup.exe` used to clone FLUJO and build it on the user's computer.
Since #1777 it installs the published `flujo-ai` package into `app\` of the
install folder, which stays the data folder. An install folder from an earlier
setup is a source checkout holding the owner's data: only files Git tracks
unchanged, Git's folder and build output may go; files the owner added stay,
and changed files, stashes or own commits keep everything.

The launcher keeps data in the install folder through `FLUJO_DEFAULT_DATA_DIR`,
so the installer refuses a package release older than `$MinimumPackageVersion`
in `scripts/install.ps1` and checks the installed package supports it before
switching the launcher. Raise that minimum when the launcher starts relying on
something newer in the package.

Enforced by:
- `tests/installer.Tests.ps1`
- `scripts/retire-source-checkout.test.mjs`
- `scripts/bootstrap-launcher.test.mjs`
