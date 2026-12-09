# An older release is superseded once a newer release is complete

The supervisor opened issues for 3.49.1 and 3.49.2 whose full check failed on
a test-script bug fixed after their tags. A tag always runs its own code, so
no rerun and no person could make those checks pass, and the issues would stay
open for ever (#1695).

Once a newer version is complete (npm, tag, image, installer, signed
inventory, full checks green, and an evidence run that passed after its release
run), an older tagged version that is not complete is superseded: its issue closes with a note naming the
newer version, its checks are no longer rerun, its red evidence no longer
keeps the evidence issue open, and its flaky note is still written.

Enforced by:
- `scripts/release-supervisor.test.mjs`
- `newestComplete` in `scripts/release-supervisor.mjs`
