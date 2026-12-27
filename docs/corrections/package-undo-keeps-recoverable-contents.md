# Package Undo keeps every recoverable item

When uninstall saved a package and its items in the trash but could not remove
the installed-package record, Undo recognizes that unchanged record and restores
the items. Only a different installed-package record proves that a later
installation now owns the name.

Enforced by:
- `packageWasInstalledAgain` in `src/backend/services/packages/packageFromFile.ts`
- `restoreDeletedEntity` in `src/backend/services/trash/entityRestore.ts`
- `__tests__/trash/entityRestore.test.ts`
