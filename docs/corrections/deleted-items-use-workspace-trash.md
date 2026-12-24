# A saved item that can be restored goes through the workspace trash service

Deleting an agent, Connected App, AI connection or package stores a complete private payload before the item leaves its normal store. List routes expose metadata only. Restore removes the trash entry only after the owning service succeeds. Entries expire after 30 days, and package children stay grouped under the package entry.

Enforced by:
- `putInTrash`, `listTrash` and `restoreTrashItem` in `src/backend/services/trash/index.ts`
- `restoreDeletedEntity` in `src/backend/services/trash/entityRestore.ts`
- `__tests__/trash/trashService.test.ts`, `__tests__/flow/flowDeleteInUse.test.ts`, `__tests__/mcp/mcpServerDeleteInUse.test.ts`, `__tests__/model/modelRestApi.test.ts`, `__tests__/packages/uninstallPackage.test.ts`
