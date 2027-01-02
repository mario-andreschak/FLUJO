# Conversation list, live updates and trash

The chat list never opens the chats to show itself. The server keeps one line per chat in memory, tells every open window what changed, and moves deleted chats to a trash.

The shapes that the page and the server share are in `src/shared/types/chatPage.ts`. The page and the server use the same functions from there for the state, the group and the order of a chat and for the filter of a list.

## The list

`conversationIndex.ts` holds the lines of all chats of a workspace. Their copy on disk is `db/conversation-index.json`; every line remembers the size and the time of the chat file it was made from. Reading, comparing and writing it is the same as for all other lists ([small indexes](./quiet-at-rest.md#lists-come-from-small-indexes)); what is said here is what only the chats have.

- At the start the copy is read and used at once, without the chats that have no file any more: a chat that was deleted right before FLUJO ended stands under the deleted chats and not in the list. Then the chat files are compared with it in the background: only file times are looked at, and only chats that changed are read, the newest first. When the copy is missing, damaged or of an older release, the summaries in `db/conversation-summaries` answer first.
- A save puts its chat into the list itself. It never waits for the list to be loaded or compared. When a slower reading of the same chat ends later, the newer one stays.
- The copy is written two seconds after a change (with more than 2,000 chats a little later, because it is written whole each time), and when the server stops. A crash loses nothing: the comparison finds what is newer.
- Files can also change without FLUJO. When the folder of the chats changed, opening the list starts another comparison.
- What a chat does right now is only in memory. What it waits for is asked from the places that hold the open questions, forms and approvals, so an answered one cannot stay behind.

`conversationList.ts` makes rows out of the lines. One function, `conversationNow`, says how a chat stands: a saved "running" that nobody works on is shown as interrupted, a stopped chat is neither running nor failed. The list for other programs (`GET /v1/chat/conversations`, with `paged=1` page by page), the one of the chat page and the stream use it. Without `paged` the list waits until every chat is known. Chats of Personas are only for the owner at this machine; the list, the helpers, the stream, deleting and bringing back use the same rule.

| Request | What it does |
| --- | --- |
| `GET /v1/chat/conversations/list` | A page of a list with its filter. The first page holds everything that needs the person or works. The cursor names the last row, so the next page goes on there whatever moved. With `by` (day, folder, agent, source, automation), `today` and `zone` the answer is cut by headings: `sections` names each with its number, `read` says how many of the rows belong to which and behind which chat a section goes on, `section` and `after` go on in one, `again` reads several as far as they were shown, `closed` names those whose rows nobody wants, and `limit=0` gives only the numbers. |
| `GET /v1/chat/conversations/ids` | The ids of all chats of a list, for "Choose all" and "Delete all". |
| `POST /v1/chat/conversations/people` | How many of these chats, or of the chats of a list, other people began, and their names: said before many are deleted. |
| `GET /v1/chat/conversations/{id}/helpers` | The helpers of a chat as a tree. |
| `PATCH /v1/chat/conversations/marks` | Pins, archives or marks chats as seen. A mark that is not named stays; `null` takes it away. Chats of linked machines can be marked as seen too; the answer then has the number of the open matters (`at.matters`). |
| `POST /v1/chat/conversations/delete` | Deletes the chats with these ids, or all chats of a list. An id that is no chat is left out, and `kept` says why. For the list of deleted chats it empties the trash. In a FLUJO with several people only an owner of the workspace deletes chats of others for good. |
| `POST /v1/chat/conversations/restore` | Brings deleted chats back. |
| `GET /v1/chat/stream` | Tells the windows of a browser what changes in the list and in the chats they show (`chat` and `from`, once for each). With `fleet` it also says what happens on the linked machines. With `changes=too` it also says which other parts of the workspace changed, with `changes=only` just that: [A FLUJO at rest does nothing](./quiet-at-rest.md). |

A filter that is not understood is refused, never ignored: the same reading of a filter decides what is deleted.

Deleting is one step for the person, however many chats it is: the chats are taken out of the list, and one small file in the trash (`conversation-trash/<time>.json`, `waitingDeletions.ts`) names them. Their own files follow one after the other behind everything else, also after a restart. Until then every reader takes such a chat for deleted, and Undo only puts it back into the list.

## Marks

`conversationMarks.ts` keeps one file for each person with `pinned`, `archivedAt` and `seenAt`. What finished before the file was made counts as seen, so an update does not turn old chats into news. A damaged file is set aside and the marks start again; the list is shown in any case.

## The stream

`chatListWindow.ts` follows the list for one window. Every change has a number. The numbers start from the clock, so they are not given twice after a crash, and `hello` names the life of the server, so a window knows when its copy belongs to another one.

A window that says how far its copy goes gets what it missed, each chat once. Changes that come together are told together, and only the changed chats are made into rows. When something cannot be told, the window is asked to read the list again; nothing is left out in silence. Every `ping` says up to which number the window was told, so a word that got lost on the way is noticed too.

## Deleting

`deleteConversations.ts` deletes chats. The new request takes their helpers along; the older ones delete exactly the chats they name, because the page asks the person about the helpers. All of them are stopped first. Then each chat moves as soon as its run has let go of it. `conversationTrash.ts` moves the saved chat and everything beside it (summary, message files, log, folder, model turns, run files) to `db/conversation-trash/<time>-<id>`, each part in the queue of the code that writes it, the saved chat first. From that moment the chat is deleted.

- Moving and bringing back can be interrupted at any place and made again. The saved chat comes back last. What lies in the place of a part is never written over; it goes into the trash record.
- Helpers come back with the chat they were deleted with, not those that were deleted earlier.
- After 30 days a record is removed. A record that cannot be removed does not keep the others, and is tried again after a longer and longer wait. Nothing of this holds up the start of the server.
- A full disk never keeps a chat from being deleted: the oldest records make room, and without any the chat is deleted for good.
- Deleting a Persona also removes its chats from the trash.
