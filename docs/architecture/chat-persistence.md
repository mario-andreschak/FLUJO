# How chats are saved

A chat has no size limit. Its files, all in the `db` folder of the workspace and
all reached through `src/backend/execution/flow/conversationFiles.ts`:

| File | Holds |
| --- | --- |
| `conversation-logs/<id>.jsonl` | Every event, one line each, only ever added to. The lasting truth. |
| `conversation-messages/<id>/<n>-<name>.json` | The messages the chat shows, up to 200 or 1 MB in a file. A larger message has a file of its own. |
| `conversations/<id>.json` | Everything else, the list of the message files, and how much of the log they hold. |
| `conversation-summaries/<id>.json` | What the sidebar needs. |

A deleted chat moves to the trash with all of them (`docs/architecture/conversation-list-index.md`).
The search has its own copy of all messages, which can be made again at any time (`docs/architecture/conversation-search.md`).

## Shown and given

A chat shows more than its AI is given: the steps of nested flows, and messages
that were left out of later requests. `SharedState.messages` is what the AI is
given. The message files hold what the chat shows; a message the AI is not given
is marked `outOfContext` or has a `depth`. `shownMessages.ts` brings the two
together. System messages are never shown, so they are kept in the state file.

## Saving

Finished messages never change in place: they are frozen, and a change puts a new
object in the list. So a save finds the message files that still fit by comparing
objects. It writes the others under new names, replaces the state file, and then
removes the files it no longer names. Adding a message writes one message file and
the state file, however long the chat is. A save that fails removes the files it
wrote, so a full disk does not get fuller with every attempt.

Going back in a chat adds one unit to its log (`appendAsOne`): after a crash the chat
holds all of it or none. It looks for the chosen message from the end of the log
(`loggedBackwards`), so it costs what came after that message, not what the chat holds. A copy gets its log first and its state file last, so it is
there as a whole or not at all, and it never waits for a run in the first chat.

A chat whose log does not hold all of its messages yet is saved in one piece, with
the messages in the state file, as FLUJO 3.51.4 and older did.

## Opening

The state file says how much of the log the message files hold, so only what was
logged after the last save is read and added. Without that number, or when a
message file is missing, the whole log is read once. A log that is there but cannot
be read right now changes nothing; the next opening goes on from the same place. A
backup fills missing messages from the log the same way, and says so when it cannot.

Only a few chats are read at the same time. A read inside another one shares its place
and never waits for a second one, so chats that wait for each other cannot happen.

A page is read from the message files it lies in. The list of files says how many
messages each holds, and holds two bytes of every id, which is enough to find the
file with a given message.

A chat somebody opened stays in memory for a while, so the next message goes out at
once. One that was only read can be given back at any time. A running chat keeps all
of its messages in memory, about 100 MB for 100,000 ordinary messages. `openMessage` is the text that
is being written; it is part of answers but never saved.

## Older FLUJO versions

FLUJO 3.51.4 and older find an empty `messages` list in the state file and rebuild
the chat from its log. What they save is read back here, and changes its shape with
the next save.
