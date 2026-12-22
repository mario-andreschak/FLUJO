# The image run waits out a slow registry, and a later try always repairs a half-finished image

Releasing 3.48.8, GHCR answered "manifest unknown" for the digest it had just
accepted, and the readback failed the image run as "Registry manifest differs".
That run had already pushed an unsigned `sha-<commit>` image, and every later
image run refused it, so only a person rerunning the old run or an admin
deleting the image could finish the release.

The readback now asks again with growing pauses (5 s up to 60 s) for at most
ten minutes when the pushed digest does not show yet; different bytes still
fail at once. Docker manifest reads, pulls and pushes are tried again after a
server error, a rate limit, a timeout, a dropped connection or an upload the
registry lost ("unknown blob", which left 3.51.3 without its image because it
counted as a real failure in the upload and in the release's last step alike)
(`retryHiccups`, and `PASSING_GLITCH` for the one rerun).
When the revision image is unsigned by GitHub's settled answer and no version
tag points at it, select hands its digest to the candidate step
(`replace_unsigned`), which builds and tests a fresh image and overwrites only
that tag after checking once more that it is still that unsigned image. A
signed candidate is still reused; unsigned bytes never gain a signature by
reuse. A run whose unsigned candidate a later run replaced signs and
publishes nothing (`assertCandidateCurrent`), so one commit never ends up with
two images.

Enforced by:
- `scripts/image-release.test.mjs` (a digest GHCR does not show yet is read again until it appears, for at most ten minutes; a push that fails with a 502 is pushed again and verified; an unsigned candidate is replaced by a freshly tested build, never reused; a signed one is reused; an unsigned one under a version tag, or one checked during a GitHub outage, still refuses; a run whose candidate a later run replaced signs and publishes nothing)
- `scripts/release-failure.test.mjs` (the log of the upload the registry lost is a passing glitch; a refused upload is not)
- `retryHiccups` in `scripts/image-release.mjs`
- `PASSING_GLITCH` in `scripts/release-failure.mjs`
- `assertCandidateCurrent` in `scripts/image-release.mjs`
