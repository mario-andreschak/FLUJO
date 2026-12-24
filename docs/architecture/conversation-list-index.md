# Conversation list index and trash

The conversation list is a workspace projection. It does not discover chats by opening every conversation when a request arrives.

## Durable projection

`src/backend/execution/flow/conversationIndex.ts` owns one in-memory map for each workspace. Its durable copy is `db/conversation-index.json`. Each entry contains the shared conversation summary plus the size and modification time of the state snapshot that produced it.

The first read loads that one index file. If it is missing or invalid, FLUJO rebuilds from the per-chat summary files and then from state snapshots where needed. A valid index answers immediately while reconciliation runs in the background. Reconciliation compares directory entries and file metadata with processor-scaled workers. It rereads only new or changed snapshots, removes missing chats, and keeps the last good summary when a changed snapshot is corrupt or unreadable.

A conversation save updates the memory map before writing its summary sidecar. Index persistence is atomic and runs outside the save path, at most once every two seconds. Shutdown flushes dirty workspace state. A restart repairs any crash between the state, sidecar, and index writes.

Project folders come from existing chat bindings and the project Git cache. List projection never starts Git. Execution events update waiting, activity, AI, completion, and version fields between durable saves. Activity is cleared when work finishes.

## List contract

The shared summary contract is in `src/shared/types/conversationSummary.ts`. `GET /v1/chat/conversations/list` reads only the memory projection and the current person's marks. It supports active, archived, deleted, and all views plus state, agent, AI, folder, machine, date, title, cursor, and page-size filters.

Helpers are folded into their root row. The root contains total, working, and waiting helper counts, and the earliest helper that needs a person is lifted to the root. `GET /v1/chat/conversations/{id}/helpers` returns the full helper tree. The established `GET /v1/chat/conversations?paged=1` response stays compatible and now gets its summaries from the same index.

Marks are stored in one small file per person and workspace. Single and batch PATCH routes update pinned, archived, snoozed, and seen values. Unread means a finish or wait time is newer than that person's seen time. The batch route can import browser pins once.

The list event stream uses monotonic workspace versions. It sends changed rows or removed ids, replays changes after a reconnect, and sends `list:reset` when the requested version is outside the retained journal.

## Deletion and recovery

Single and bulk deletion stop running work before moving chat artifacts to `db/trash`. Selecting a root includes every helper below it. State, message segments, summary, log, model-turn archives, run resources, and project binding move together. Person-owned project files are not touched.

Trash manifests retain the last list summary, so deleted chats remain available through `view=deleted`. Restore moves the same artifact set back and refreshes the index without restarting work. A scheduled sweep removes entries after 30 days. Because Node cannot schedule the whole retention period in one timer, maintenance schedules the longest supported delay and checks again until the real expiry time.

## API consumers

The typed client in `src/frontend/services/chat` covers list reads, per-chat and batch marks, helper trees, list events, bulk deletion by ids or filters, restore, and the existing compatibility calls. The current Chat component is not coupled to these new contracts.
