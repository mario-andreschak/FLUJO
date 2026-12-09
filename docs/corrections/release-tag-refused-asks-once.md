# A release tag GitHub refuses ends in one issue with the one step, never a rerun loop

GitHub lets the built-in token create a tag (or a branch, or a release) only
while the tag's workflow files match main's. That holds whether the tagged
commit is older or newer than main. A fork tried both, and a commit main
lacks, with the same workflow files, was accepted. Since a release tags the
commit it started with, a workflow change merged into main during the release
made 3.49.5's tag fail on every rerun.

The last step now makes the tag with the release tag app's token when the
owner has set that app up, and uses that token for the tag only. Without the
app, or when GitHub refuses it, the step tries the built-in token once. A
refusal is never retried. The step stops with a marker. The release
supervisor reads the marker and does not rerun. It opens one assigned issue
with the exact `gh api … git/refs` command, and reruns the step once the tag
exists.

Tagging earlier, right after the commit's checks pass, is not the way out. A
tag would then name a version npm may never get, and the run that wrote to
npm owns the version.

Enforced by:
- `scripts/npm-release.test.mjs`
- `scripts/release-supervisor.test.mjs`
- `tagWasRefused` in `scripts/npm-release.mjs`
