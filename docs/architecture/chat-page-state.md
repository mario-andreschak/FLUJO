# Chat page state contract

The new chat page is being built beside the current page in
`src/frontend/chat`. It is not mounted at `/chat` yet. This foundation gives
the later reading column, message box, list and details panel one shared view of
server state.

## Owners

- `src/shared/types/chatPage.ts` is the request, snapshot and stream agreement
  shared by the page and server.
- `src/frontend/chat/api` owns typed requests and the one event stream used by
  a browser window.
- `src/frontend/chat/store` owns list rows, opened chats, pending changes,
  drafts, open matters and stream positions.
- Components subscribe to the smallest value they show through
  `useChatStore`. Updating one streamed message keeps every other message
  object unchanged.

The store is a small local external store with `get`, `set` and
`subscribe`. Zustand was considered but is not already a dependency, and its
vanilla store would not remove the reconciliation, draft, paging or test seams
that make up this state owner. The local implementation avoids adding a package
for a small interface and exposes deterministic comparison and publish counts
for the performance checks.

## Server truth and pending changes

Snapshots and stream positions are the durable truth. Sending, renaming,
deleting and answering appear locally first. Each remains a pending change until
the server accepts it or sends its canonical event. A refusal restores the
previous server value and exposes a catalog message. A lost answer keeps the
same client message id and retries it after reconnection, so the server can
return the first accepted message instead of making another one.

Chat events are applied only in sequence. Repeated events are ignored. A gap,
stream reset or server restart loads one current snapshot and resumes from its
position. List changes are combined in one microtask and update only the named
rows. Opened chats use a least recently used cache with at least ten entries and
more on machines that report more memory.

## Drafts

Draft text, files and setup are stored in IndexedDB after 300 ms and immediately
when the page hides. BroadcastChannel carries saved drafts to other windows.
The newest saved draft replaces an untouched box. A box being edited keeps its
local text. If IndexedDB is missing, busy or full, the draft stays in memory and
the box can show `chat.draft.notSaved`.

## Checks

The stand-in server in
`__tests__/frontend/chat/standInServer.ts` implements the same API and stream
agreement. It can delay, repeat, reorder or lose answers and events, break a
stream, restart, open another window and delete a chat. Property tests compare
the final store picture with the server after random combinations of those
events.

`flujo/chat-folder-imports` keeps feature folders independent. Features may
read the store and import API contracts as types. The API folder knows only the
server and shared contracts.
