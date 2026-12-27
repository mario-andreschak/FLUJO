# What a person wrote or read before is never new to them

After a changed message or a branch the chat opened many screens above it, at "New since
your last visit" with "4 new", although the person had read all of it. An old chat opened
through the search said "3 new" with nothing new in it. The server says what was seen last
(`lastSeen` in `chatSnapshot.ts`): an own message and everything copied from the first chat
count. The button to the end counts only what came since the chat was opened.

Enforced by:
- `__tests__/frontend/chat/talk/talkOfChat.test.tsx`
- `__tests__/frontend/chat/talk/talkMarks.test.ts`
