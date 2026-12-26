# Finding what was said

The search looks at the titles of all chats and at everything that was said in them. It never opens the chats to answer: a copy of all messages stands in an index, `db/search/chats.sqlite` in the folder of the workspace. The chats stay the truth. The index can be deleted at any time and is made again.

| Request | What it does |
| --- | --- |
| `GET /v1/chat/conversations/search?q=` | Looks in all chats. It takes the filters of the chat list (`view`, `folder`, `status`, ...), `in=title`, `in=text` or both, `limit` and `cursor`. Chats with the words in their title come first, then those whose agent or Persona has them in its name, then the others with the sentence that was found. Each part goes from the newest to the oldest, and every chat is there once. What a helper said counts for the chat that started it; `hit.chat` names the helper. `without=title` leaves out the chats with the words in their title: the page has them from the chat list at once and shows these chats below. With `helpers=own` the chats of helpers are found on their own and `persona` says whose chat it is, because the history of the page shows both. |
| `GET /v1/chat/conversations/{id}/search?q=` | Every place in one chat, the newest first. Without `q`: everything the person said there. |
| `GET /v1/chat/conversations?dimension=content&search=` | The older list, for other programs. It has every chat in which somebody said exactly this text, also when it is only one or two letters long, and none of what was said. |

While chats are still missing in the index, an answer of the first two has `indexed`, a number below 1. It holds what was found so far; the page asks again after a moment. The older list knows no `indexed`: it waits until all chats were read, as it always did.

## What is found

- A message must hold every word that was asked for, wherever in it. Words between quotation marks belong together.
- Upper and lower case, accents and parts of words make no difference (`src/shared/utils/searchWords.ts`).
- One or two letters are only looked for in names. In Chinese, Japanese and Korean one sign is enough.
- Texts, what the AI asked its tools to do and what they answered are searched. Of a tool text above 64 KB the first and the last 32 KB count. Steps of helpers are found in the chats of the helpers.
- Chats of Personas are only found by the owner at this machine, by the same rule as in the chat list. Which chats may be found is decided for every question and not kept in the index.
- A deleted chat is only found in the list of deleted chats, by its name and by what was said in it, until it is deleted for good.

## The index

One worker thread for each workspace has the index (`conversationSearchWorkerSource.ts`). It uses the SQLite that comes with Node, so nothing has to be installed. `conversationSearchWorker.ts` starts it with the server, tells it which chats changed and passes questions on. Everything that takes time happens in the thread.

The index has two tables of words: every three letters in a row, and every one and two signs of Chinese, Japanese and Korean. They only narrow the search down. Whether a message really holds the words is checked on its text.

- **After a save** only the message files that are new are read (`docs/architecture/chat-persistence.md`), and what the log knows beyond them. Of the log the index remembers how far it was read, so of a long answer that is not saved yet only the new lines are read. A long chat is therefore up to date as fast as a short one.
- **At the start** each chat is compared with the size and time of its files. Only chats that differ are read, those that change first, then the newest.
- **While it is built** the thread adds a little at a time and answers questions in between.
- **A deleted chat** stays in the index. Its files move into a folder of the trash as they are, so nothing is read again, and the thread is told that folder.
- **After chats were deleted for good** the thread gives their room in the file back to the disk, a little at a time, until less than a tenth of the file is unused. The text of a deleted message is overwritten at once.
- **On a disk that is nearly full** (the same rule as in Settings, Storage) the whole index goes, because new messages need the room more. It comes back by itself when there is twice as much room as it had.

Two FLUJOs that use the same folder use the same index. Each step reads what the file says at that moment. A chat is read by one of them at a time: the one that began last goes on, and the other one waits until the chat is in the index, then goes on with the next. If both added the same chat at once, one could take a message away that the other one had just moved.

## When something is in the way

| What happens | What the search does |
| --- | --- |
| The index is missing, damaged, or was written by another version of FLUJO | It is deleted and made again. |
| FLUJO stops in the middle | Every step is saved as a whole. A part of a chat that was not read to its end is read again. |
| The disk is nearly full | The index is deleted, and the chats are read directly, more slowly, until there is room again. |
| Somebody holds the file, or it cannot be opened | The chats are read directly. Every minute the thread tries to open the index again, also when nobody searches. |
| Node has no SQLite, or it cannot take words apart into letters | The chats are read directly, always. |
| A chat cannot be read | It holds up nobody. It is tried again after a longer and longer wait, up to a minute. The list names it below the search. |
| A chat is larger than the memory | It is read and indexed a few megabytes at a time, also an old chat that lies in one file. |
| One message is larger than an eighth of the memory Node may use | It would take FLUJO down, so this message is left out. Everything else in the chat is found, and the list names the chat below the search. |
| The thread ends | It is started again and the question is asked once more. |

Node prints a warning when its SQLite is used for the first time, because the module is still marked as experimental. The thread loads nothing else of that kind, so it is started with `--disable-warning=ExperimentalWarning`. Every other warning, there and in FLUJO, is shown.

A backup of a workspace leaves the index out. Deleting a workspace ends the thread first, so nothing holds the folder, and no search starts it again until the folder is gone.
