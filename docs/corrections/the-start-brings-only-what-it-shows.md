# The start brings only what it shows, and asks for it once

The first page loaded the talk of a chat, the sheets of the setup and the view
of apps although none of them was open, in 62 files, and asked the server its
questions one round after the other once they were all there. A part that opens
later is loaded where it opens, with `lazyOptional` or `lazyEssential`. What the
first picture shows is asked for by the script at the top of the page
(`startScript`), and `fetch` hands these answers to whoever asks first.

Enforced by:
- `__tests__/architecture/startStaysLight.test.ts`
- `__tests__/frontend/hooks/startScript.test.ts`
- `START_FILES` in `next.config.mjs`
