# Finding what was said

The search looks at the titles of all chats and at everything that was said in them. It never opens the chats to answer: a copy of all messages stands in an index, `db/search/chats.sqlite` in the folder of the workspace. The chats stay the truth. The index can be deleted at any time and is made again.

| Request | What it does |
| --- | --- |
| `GET /v1/chat/conversations/search?q=` | Looks in all chats. It takes the filters of the chat list (`view`, `folder`, `status`, ...), `in=title`, `in=text` or both, `limit` and `cursor`. Chats with the words in their title come first, the others follow with the sentence that was found. Both parts go from the newest to the oldest, and every chat is there once. What a helper said counts for the chat that started it; `hit.chat` names the helper. |
| `GET /v1/chat/conversations/{id}/search?q=` | Every place in one chat, the newest first. Without `q`: everything the person said there. |
| `GET /v1/chat/conversations?paged=1&dimension=all&search=` | The older list with the same search. Chats that were found by their text have `foundText`, the sentence. The history of the page uses it, because this list also knows origins, agents and the names of Personas. |

While chats are still missing in the index, an answer has `indexed`, a number below 1. It holds what was found so far; the page asks again after a moment. Programs that use the older list with `dimension=content` do not know `indexed`: they wait until all chats were read, as they always did, and get no text of a message.

## What is found

- A message must hold every word that was asked for, wherever in it. Words between quotation marks belong together.
- Upper and lower case, accents and parts of words make no difference (`src/shared/utils/searchWords.ts`).
- One or two letters are only looked for in titles. In Chinese, Japanese and Korean one sign is enough.
- Texts, what the AI asked its tools to do and what they answered are searched. Of a tool text above 64 KB the first and the last 32 KB count. Steps of helpers are found in the chats of the helpers.
- Chats of Personas are only found by the owner at this machine, by the same rule as in the chat list. Which chats may be found is decided for every question and not kept in the index.
- Deleted chats are not found. A chat that comes back from the trash is.

## The index

One worker thread for each workspace has the index (`conversationSearchWorkerSource.ts`). It uses the SQLite that comes with Node, so nothing has to be installed. `conversationSearchWorker.ts` starts it with the server, tells it which chats changed and passes questions on. Everything that takes time happens in the thread.

The index has two tables of words: every three letters in a row, and every one and two signs of Chinese, Japanese and Korean. They only narrow the search down. Whether a message really holds the words is checked on its text.

- **After a save** only the message files that are new are read (`docs/architecture/chat-persistence.md`), and what the log knows beyond them. A long chat is therefore up to date as fast as a short one.
- **At the start** each chat is compared with the size and time of its files. Only chats that differ are read, those that change first, then the newest.
- **While it is built** the thread adds a little at a time and answers questions in between.

## When something is in the way

| What happens | What the search does |
| --- | --- |
| The index is missing, damaged, or was written by another version of FLUJO | It is deleted and made again. |
| FLUJO stops in the middle | Every step is saved as a whole. A part of a chat that was not read to its end is read again. |
| The disk is full, or somebody holds the file | The chats are read directly, more slowly. After a minute the index is tried again. |
| Node has no SQLite, or it cannot take words apart into letters | The chats are read directly, always. |
| A chat cannot be read | It holds up nobody. It is tried again after a longer and longer wait, up to a minute. |
| The thread ends | It is started again and the question is asked once more. |

Node prints a warning when its SQLite is used for the first time, because the module is still marked as experimental. The thread loads nothing else of that kind, so it is started with `--disable-warning=ExperimentalWarning`. Every other warning, there and in FLUJO, is shown.

A backup of a workspace leaves the index out. Renaming or deleting a workspace closes it first, so Windows does not hold the folder.
