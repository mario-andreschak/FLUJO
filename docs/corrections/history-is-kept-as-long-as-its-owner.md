# History lives as long as the thing it belongs to; age and number never delete it

The runs of an automation, the earlier versions of a shared item, the results,
helper tasks and workflow runs of a chat, and the events of a Persona were cut
at 100 entries, 7 days or 90 days, so people lost what they still needed. Move
older entries into packed pages (`packEntries`) or a packed file
(`writePackedJson`) and offer them page by page. Records that belong to a chat
are deleted with it: add their deletion to `deleteChatRecords`. What nothing
mentions any more is removed only while the disk is nearly full.

Keep the unpacked part small in text as well as in number, and pack before you
save it: runs with outputs of megabytes made one file that took seconds to
write. A search that decides what is deleted ends without deleting when it
cannot read a place, because an unreadable file may still name what it is about
to remove. When something cannot be deleted, the entry that leads to it stays,
so that the next try finds it.

Enforced by:
- `__tests__/scheduler/runHistoryKept.test.ts`
- `__tests__/sharedItems/history.test.ts`
- `__tests__/backend/services/storageCare.test.ts`
- `__tests__/flow/conversationTrash.test.ts`
- `__tests__/flow/flowVersions.test.ts`
- `__tests__/api/humanTasksRoute.test.ts`
- `__tests__/flow/runResourceStore.test.ts`
- `__tests__/backend/services/subflowTaskStore.test.ts`
- `__tests__/backend/statistics/statistics.test.ts`
- `__tests__/earlierFiles/room.test.ts`
- `packEntries` in `src/utils/storage/packedPages.ts`
- `deleteChatRecords` in `src/backend/services/storageCare/chatRecords.ts`

Prose: whether a new record belongs to a chat, an agent, an automation or a team, and who deletes it, needs judgment.
