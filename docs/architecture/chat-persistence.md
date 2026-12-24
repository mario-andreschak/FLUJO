# Chat persistence

A chat state file contains run metadata, `messages: []`, ordered message segment descriptors, and the durable log position covered by the save. Finished messages live in `db/conversation-messages/<conversation id>/` in files of at most 200 messages or 1 MB. One larger message occupies its own file.

## Saving

A save compares finished message objects with the last loaded layout. It writes changed segments under new generation names, atomically replaces the state file that names them, then removes segment generations the state no longer names. A crash before state replacement leaves the earlier complete generation readable. A crash after replacement leaves the later generation readable. Opening or saving the chat removes unreferenced files.

The append-only JSONL log remains the compatibility and crash-recovery copy. The state records the byte offset and sequence it covers, so recovery reads only later events. Complete 16 MB log parts are derived from the JSONL stream and can be rebuilt from it. Keeping the JSONL intact lets FLUJO 3.51.4 rebuild a segmented chat.

## Reading

A running turn currently loads every message segment. This is the first loading step: moving old messages out of a running chat's memory is separate work.

Read-only pages load the state descriptor and only the overlapping message segments. Segment descriptors carry a compact ID locator. It can produce extra candidates but cannot return a message without checking its exact ID. The last page needs only segment counts, so it does not inspect earlier segments. Legacy inline state and descriptors without a locator remain readable.

The message page route accepts one of `before`, `after`, or `around`, plus any positive safe-integer `limit`. With no anchor it returns the last page. A live in-memory chat is paged from its newest state and includes `openMessage` while an answer is being written. `openMessage` is transient and is not saved as a finished message.
