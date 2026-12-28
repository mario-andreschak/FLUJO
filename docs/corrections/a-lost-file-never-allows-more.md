# A lost file never allows more than it did

When a choice makes FLUJO stricter, a missing, empty or damaged file never
means "nobody chose anything". The list of people has a note beside the
workspaces that says sign-in is on (`scripts/sign-in-note.mjs`). The settings
of a workspace, what agents and apps may do, and where shared values may go
have a copy beside them (`KEPT_TWICE` in `src/utils/storage/backend.ts`); a new
file of this kind joins that list. The file with the password of the saved keys
has its own copies (`src/utils/encryption/keyFileCopies.ts`). A file
whose absence already means the strict choice (network reach, linked machines,
the owner policy) needs neither.

Enforced by:
- `__tests__/accounts/peopleListKept.test.ts`
- `__tests__/accounts/accountsCli.test.ts`
- `__tests__/backend/instrumentationStartupRetry.test.ts`
- `__tests__/storage/strictSettingsKeptTwice.test.ts`
- `__tests__/encryption/keyFileCopies.test.ts`
