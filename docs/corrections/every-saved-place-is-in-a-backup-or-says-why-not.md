# Every saved place is in a backup, or a list says why not

The page promised "your agents, chats, automations and settings", but the file had no automations and only the
colours of the settings. Nobody noticed, because a new place on the disk was never compared with the backup.

Enforced by:
- `__tests__/settings/everythingInABackup.test.ts`
- `STORAGE_KEYS` in `src/backend/services/backups/layout.ts`
