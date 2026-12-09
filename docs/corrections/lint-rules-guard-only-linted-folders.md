# A lint rule guards a folder only when `npm run lint:all` lints that folder

`flujo/no-agy-credential-access` was switched on for `bin/`, but no lint
script passed `bin` to eslint, so the file that runs agy and Google's installer
was never checked. `npm run check:corrections` now compares the `files` of
every block in eslint.config.mjs that switches a cited rule on with the folders
`lint:all` lints, and names the folder to add.

The ESLint run before merging (`node scripts/test-related.mjs`) had its own
folder list without `bin/`. It now reads the folders from `lint:all`, so a
folder added there is linted before merging too.

Enforced by:
- `scripts/check-corrections.test.mjs`
- `npm run check:corrections`
- `scripts/repository-checks.test.mjs`
- `lintedFolders` in `scripts/repository-checks.mjs`
