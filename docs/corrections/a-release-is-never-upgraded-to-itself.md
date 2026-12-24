# The upgrade check of an npm release starts from an older release than the one it checks

The installer check and the full check on a release tag run after npm has the
release. Their upgrade step installed `flujo-ai@latest` as "the previous
release", which was the release under test itself: 3.51.4 was upgraded to 3.51.4.
So no release ever had a real upgrade checked on Windows (found Dec 23, 2026).

`--from npm:previous` asks npm for the newest release older than the one under
test. The installer, the npm release and the two npm checks of a release tag use
it. Checks of main start from `npm:latest`, the code people have today, even
while main still carries that release's number.

The Docker image is protected in another place: `publish-image.yml` upgrades
from `flujo:latest` before it pushes the new image, so that is the release
before. The Docker check of a release tag (`image-acceptance`) runs after the
push. There `flujo:latest` is the release itself, so it proves backup, restart
and restore, but no upgrade.

Enforced by:
- `versionBefore` in `scripts/packaged-acceptance/targets.mjs`
- `assertPackagedAcceptance` in `scripts/workflow-contract.mjs`
- `scripts/packaged-acceptance.test.mjs`
- `scripts/workflow-contract.test.mjs`
