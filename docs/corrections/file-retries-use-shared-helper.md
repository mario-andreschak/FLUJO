# Short-lived file errors are waited out only through `src/utils/transientFileRetry.ts`, never by a hand-written retry loop

Antivirus, the indexer or a reader holding a file open makes Windows refuse a
read (`EBUSY`) or a rename over the file (`EPERM`) for a moment. Hand-written
copies of the retry drifted apart: some missed codes, none could be cancelled
or traced, and the private approval check, the owner sign-in file, storage
reads and the approval writer's rename had no retry at all, so an installed
FLUJO could refuse a resource listing (#1050). Use `retryTransientFileOperation`
with a `label`, or `replaceFileWithRetry` for a rename; pass `beforeAttempt` or
`isTransient` for extra checks.

A folder is removed with `removeWithRetry`, and in the launchers and scripts with `removeFolder` of `bin/remove-folder.mjs`.
`fs.rm` with `recursive` and `maxRetries` tries again at every level of the folder. On December 25, 2026, one test program
that was left behind on Windows, five folders deep, kept every later test run waiting for its cleanup without an end. On
January 1, 2027, the check of all endings stood still for an hour at the same place.

Enforced by:
- `flujo/no-hand-rolled-file-retry`
- `no-restricted-syntax` in `eslint.config.mjs` (`maxRetries` beside `recursive` in `bin`, `desktop`, `e2e` and `scripts`)
- `scripts/remove-folder.test.mjs`
- `__tests__/utils/transientFileRetry.test.ts`
- `__tests__/utils/fileRetryCallers.test.ts`
- `scripts/smoke-file-locks.test.mjs`

Verified by:
- `npm run smoke:mcp-artifacts` (on Windows it lists resources while holding real exclusive and reader locks on the owner, approval and server-config files)
