# A waiting chat always shows what it waits for

A message sent in the moment the last answer ends starts a new run on the server. The page did not hear of that run,
so the chat said "Waiting for you" with nothing to press but "Stop" (scripted pilot, December 25, 2026).

The page never concludes from a run what a chat waits for. The server tells it on the one connection of the window,
apart from the runs, and every change has a number. When a number is missing, the page reads again what waits. A new way
to start or continue a run needs nothing of its own for this.

Enforced by:
- `__tests__/frontend/components/chatStore/following.test.ts` (stands in the chat, also when nothing was heard of the
  run that asks; notices with the next ping that a word got lost, although nothing else happens)
