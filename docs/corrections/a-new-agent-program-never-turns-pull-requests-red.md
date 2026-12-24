# Pull requests test a pinned release of a program FLUJO starts; the newest one has its own daily check

Antigravity 1.6.4 came out on December 24, 2026 and turned every pull request
red within half an hour, because the tests installed whatever was newest. Nobody
who opened one of them had changed anything about Antigravity, and people who
already had 1.6.4 could not use it in FLUJO.

Pull requests and releases use the release in `scripts/agy-checked-release.json`.
`newest-antigravity.yml` tests main with Google's newest release once a day and
as soon as a new one is out, and keeps one issue open with the version and the
failed tests until it passes. Codex and Claude Code are pinned already: pull
requests test the ones in the lock file. FLUJO downloads a newer Codex by itself
once a day and uses it only after its own check
(`docs/features/models/codex-updates.md`).

Enforced by:
- `scripts/newest-antigravity.test.mjs`
- `scripts/workflow-contract.test.mjs`
- `scripts/antigravity-cli-artifact.test.mjs`
