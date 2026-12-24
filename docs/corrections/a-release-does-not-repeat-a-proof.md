# A release repeats no check that already passed on the same code, and names where that check runs

Until December 23, 2026 a release built the app four times and ran the same
checks up to three times: the installer repeated the full check's Windows run of
the packed packages, the Docker image built the app beside the one inside the
image, and preparing the npm packages ran the types, lint and script tests that
main's check had just run on the same commit.

A check may leave a release step only when the same promise stands somewhere that
runs before people can install the version, and a test ties the two together: the
installer to the full check on Windows, preparing to main's check of the exact
commit, and the image to the app main's check stored.

Enforced by:
- `scripts/installer-release.test.mjs` (the full check runs the packed packages on Windows, and nothing is published or tagged before it)
- `scripts/release-verification.test.mjs` (each command that preparing dropped runs in a required job of `.github/workflows/verify.yml`)
- `assertImageAppBuiltOnce` in `scripts/workflow-contract.mjs`
