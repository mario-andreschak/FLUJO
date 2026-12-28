# A page that goes away asks only for the person's last word

Somebody deleted three chats, pressed "Undo" and reloaded the page at once, and
the chats were gone. When a page goes away its open requests break off, nothing
can wait for an answer any more, and what the person did is asked for in one
moment. The server gets such requests in any order. Asking in the right order
(December 26, 2026) was not enough: the deletion that was asked for once more
overtook its Undo in five of 30 reloads.

So a change says what it `sets`. When the page goes away, a change leaves out the
chats where a later one sets the same. Name in `sets` whatever a person can do
twice or take back.

Enforced by:
- `__tests__/frontend/components/chatStore/ownChanges.test.ts` (a page that goes away)
- `e2e/features/chat-list.spec.mjs` (a chat is renamed, chosen, deleted and brought back)
- `sets` in `src/frontend/chat/store/changes.ts`
