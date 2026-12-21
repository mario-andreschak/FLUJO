# A chat page never keeps a run live on its own word: when the server reports the run it shows finished, the page checks a fresh snapshot and lets the run go, even if that run's "done" event never reached it

The page used to drop its spinner only when the run's `run:done` event came
over its own stream. A page that joined a 36-minute run lost that one event in
the final burst of messages, reconnected past it, and showed "Running: Chat …
may be stuck" until a reload while the sidebar already said finished (Dec 20,
2026). Queued messages waited behind it. Now a reset or a stream the browser
gave up on reloads the chat and lets a finished run go, and a run the sidebar
reports finished is checked again after 10 quiet seconds. A run the page has
only just asked for is left alone until the server sends its first event, so a
stale "completed" from before the send cannot end it.

Enforced by:
- `__tests__/frontend/components/ChatMissedRunEnd.test.tsx`
- `__tests__/chat/eventStreamControlClient.test.ts`
- `recoverLiveStream` in `src/frontend/components/Chat/index.tsx`
