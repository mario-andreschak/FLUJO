# All windows of a browser share one lasting connection

A browser allows six connections to one address. Every lasting one that a window has for itself takes one away, so with a few windows side by side nothing answers any more. Whatever a page wants to hear all the time goes over `listen` in `src/frontend/services/oneStream.ts`, as one more part of `GET /v1/chat/stream`. Do not open an `EventSource` for it. Only what ends with a piece of work, like the voice of an agent while it speaks, may have its own.

Enforced by:
- `__tests__/frontend/components/oneStream.test.tsx`
- `__tests__/frontend/components/changesBetweenWindows.test.tsx`
- `__tests__/chat/chatStreamChanges.test.ts`
