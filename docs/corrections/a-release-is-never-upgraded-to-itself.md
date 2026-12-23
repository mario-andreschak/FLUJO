# The upgrade check starts from an older release than the one it checks

The installer check and the full check on a release tag run after npm has the
release. Their upgrade step installed `flujo-ai@latest` as "the previous
release", which was the release under test itself: 3.51.4 was upgraded to 3.51.4.
So no release ever had a real upgrade checked on Windows (found Dec 23, 2026).

`--from npm:previous` asks npm for the newest release older than the one under
test. The installer, the npm release and every release tag use it. Checks of main
start from `npm:latest`, the code people have today, even while main still
carries that release's number.

Enforced by:
- `versionBefore` in `scripts/packaged-acceptance/targets.mjs`
- `assertPackagedAcceptance` in `scripts/workflow-contract.mjs`
- `scripts/packaged-acceptance.test.mjs`
- `scripts/workflow-contract.test.mjs`
