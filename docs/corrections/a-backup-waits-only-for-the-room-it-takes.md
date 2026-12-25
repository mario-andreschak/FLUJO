# A backup waits for the room it takes, not for the size of what it packs

A backup compared the size of the files with the free space, but text shrinks to about a tenth when it is packed. On a
small disk a backup waited forever although it would have fitted. `RoomToCome` (`src/backend/services/backups/roomToCome.ts`)
counts text apart from pictures and other files and learns from what was packed already. If the disk is full all the same, the backup waits for more
room than there was.

Enforced by:
- `__tests__/settings/backupsOfAnySize.test.ts`
- `RoomToCome` in `src/backend/services/backups/roomToCome.ts`
