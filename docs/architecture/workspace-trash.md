# Workspace trash

FLUJO has one trash service per workspace in `src/backend/services/trash`. It is the shared deletion boundary for agents, Connected Apps, AI connections and packages. Chats, automations, tickets and roles can use the same service when they add restorable deletion.

## Storage contract

`putInTrash` saves an item with these parts:

- a kind, stable item ID and label
- deletion and expiry times
- optional result counts and parent entry ID
- a private payload with the saved item and the references needed to restore it

`listTrash` returns metadata only. It never returns the private payload to a list page. `restoreTrashItem` passes a cloned payload to the owning backend service, and removes the entry only after restore succeeds. A failed restore keeps the entry so it can be tried again. Parent entries restore their hidden child entries in the same operation, which makes a package and its contents one deleted item in the page.

The file is stored through the normal workspace storage helpers and write chain. Workspace context selects the file, so items cannot appear in another workspace. Stored keys and app settings remain in the same protected representation they used before deletion. The trash service does not decrypt or copy secrets into route responses.

## Retention

Entries expire 30 days after deletion. Every trash operation removes expired entries before continuing. Expiry also calls the kind-specific disposal hook for data that lives outside the trash file. Connected App bundle folders remain available for restore and are removed when their trash entry expires.

## Entity ownership

The general service owns storage, metadata, retention, parent-child grouping and restore completion. It does not know how an agent, app, AI connection or package is saved.

`entityRestore.ts` owns the current entity adapters. Each deletion payload includes the complete item plus snapshots of changed references. Restore merges those references into their current owners instead of replacing unrelated changes made after deletion.

Deleting removes the item from its normal store before the route succeeds, so every other FLUJO list and lookup treats it as gone. Work that already started uses the snapshot or lease it began with. New work uses repaired references or reports that the saved place needs a replacement.

## HTTP boundary

`GET /api/trash?kind=<kind>` lists top-level metadata for the current workspace. `POST /api/trash/<trash-id>/restore` restores that entry. Both routes use the workspace and unlock gates. Delete routes keep their existing request shapes: an old replacement plan is still accepted, while no plan means delete now and repair automatically.
