# A waiting chat always shows what it waits for

A message sent in the moment the last answer ends starts a new run on the server, and the page does not follow that one.
When the run asked for an approval before the list of chats had shown it running, the chat said "Waiting for you" with
nothing to press but "Stop" (scripted pilot, December 25, 2026).

When a chat waits and the page does not know for what, `Chat/index.tsx` asks the server until the card is there. A new
way to start or continue a run needs nothing of its own for this.

Enforced by:
- `__tests__/frontend/components/ChatMissedRunEnd.test.tsx` (shows the approval of a run that began with a message sent while the last one ended)
