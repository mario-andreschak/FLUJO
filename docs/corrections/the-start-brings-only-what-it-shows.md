# The start brings only what it shows, and asks for it once

The first page loaded the talk of a chat, the sheets of the setup and the view
of apps although none of them was open, in 62 files, and asked the server its
questions one round after the other once they were all there. A part that opens
later is loaded where it opens, with `lazyOptional` or `lazyEssential`. What the
first picture shows is asked for by the script at the top of the page
(`startScript`), and `fetch` hands these answers to whoever asks first. What
nobody took right after the first page appeared is forgotten: a page opened
later once showed it as if it were new. So ask early only what the page always
asks itself, in the same words.

A browser asks for six files at a time. When the styles alone were six, the
words and these questions waited one round more, so `START_FILES` divides the
styles too. The frame has no `Suspense` around the page: a head that stood there
before the first page made that page come 0.3 seconds later.

Two parts of a page that need the same ask for it once: whether FLUJO is
locked, who is signed in, who uses an agent, the world, and what works beside a
chat. A part does not read again because it was just made; only a change is a
reason to.

Enforced by:
- `__tests__/architecture/startStaysLight.test.ts`
- `__tests__/frontend/hooks/startScript.test.tsx`
- `e2e/features/app-frame.spec.mjs`
- `__tests__/frontend/hooks/useEditLease.test.tsx`
- `__tests__/frontend/components/chatStore/topics.test.ts`
- `__tests__/frontend/agents/agentsPage.test.tsx`
- `START_FILES` in `next.config.mjs`
