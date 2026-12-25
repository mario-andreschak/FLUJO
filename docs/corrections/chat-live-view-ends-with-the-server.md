# A chat page never keeps a run live on its own word: what the server says last counts, also when the word that ended the run never reached the page

The page used to drop its spinner only when the run's `run:done` event came
over its own stream. A page that joined a 36-minute run lost that one event in
the final burst of messages, reconnected past it, and showed "Running: Chat …
may be stuck" until a reload while the sidebar already said finished (Dec 20,
2026). Now every word of a chat has a number and each ping of the stream names
the newest one. A page that misses a number, or meets a server that started
anew, reads the chat again. The list, the head and the talk show the same run,
made by one rule from the server's words.

Enforced by:
- `__tests__/frontend/components/chatStore/following.test.ts`
- `__tests__/frontend/components/chatStore/everyOrder.property.test.ts`
- `chatRunAfter` in `src/shared/chatRun.ts`
