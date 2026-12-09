# The Docker image of a release builds on the release tag, so merges into main after the npm packages are out cannot stop it

FLUJO 3.49.0 reached npm on Dec 8, 2026, but its Docker image was refused:
merges into main resumed once npm was done, and the image workflow insisted
that main still named the release commit (#1600). Holding every merge for the
hour the image takes does not hold with several sessions merging. The image
workflow now runs on `v<version>`, like the installer, and is signed on that
tag. Before each registry write it checks that the tag still names the exact
release commit, that main still contains it, and that every npm package of the
version has the bytes the npm release run signed at that commit. `latest`
moves only when npm's `latest` is the same version.

Enforced by:
- `scripts/image-release.test.mjs` (main moved on after npm and the image still publishes; a moved tag, rewritten main, missing or different npm bytes, or an unsigned npm tarball is refused before any push; an older version never takes `latest`)
- `scripts/require-release-verification.test.mjs` (the image is accepted only on its matching release tag)
- `scripts/npm-release.test.mjs` (the release dispatches the image on the tag; a resumed last step with the tag in place finishes after main moved, and without the tag it still refuses)
- `scripts/release-github.test.mjs` and `scripts/release-arguments.test.mjs` (`npm run release -- --resume` reruns a failed release whenever main still contains it, before or after its tag, and refuses one whose tag names another commit)
