# Bringing a backup back never takes a key, an address or a start command away

A backup leaves keys out on purpose. Putting its list in the place of the list that is here emptied every AI and every
app, also the built-in ones. What comes back is put together with what is here, and the answer names what still needs a
key, an address or a sign-in. An app that has another name since keeps it, and the agents and automations of the backup
come back with that name; another app that got the old name is never mixed with it.

Enforced by:
- `__tests__/settings/backupKeepsWhatWorks.test.ts`
- `__tests__/settings/everythingInABackup.test.ts`
- `__tests__/mcp/renamedAppGoesOn.test.ts`
- `restoreModels` in `src/backend/services/model/restoredModels.ts`
- `restoreServerConfigs` in `src/backend/services/mcp/serverConfigRestore.ts`
- `stillNeeded` in `src/backend/services/backups/stillNeeded.ts`
