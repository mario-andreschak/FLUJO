# A backup remembers which nearby AI needed a key

An ordinary backup never stores an AI key. It stores only whether a nearby AI connection had a real key, so the restore report can name that connection after the key is left out. A connection that accepts any key is not named, and the backup note is removed before the model is saved.

Enforced by:
- `__tests__/settings/backupKeepsWhatWorks.test.ts`
- `__tests__/settings/backupRestoreRoutes.test.ts`
- `ordinaryBackupDataForWrite` in `src/backend/services/workspace/backupExport.ts`
- `stillNeeded` in `src/backend/services/backups/stillNeeded.ts`
