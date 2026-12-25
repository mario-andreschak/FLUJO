# Bringing a backup back never takes a key, an address or a start command away

A backup leaves keys out on purpose. Putting its list in the place of the list that is here emptied every AI and every
app, also the built-in ones. What comes back is put together with what is here, and the answer names what still needs a
key, an address or a sign-in.

Enforced by:
- `__tests__/settings/backupKeepsWhatWorks.test.ts`
- `restoreModels` in `src/backend/services/model/restoredModels.ts`
- `restoreServerConfigs` in `src/backend/services/mcp/serverConfigRestore.ts`
- `stillNeeded` in `src/backend/services/backups/stillNeeded.ts`
