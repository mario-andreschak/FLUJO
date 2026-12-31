# What comes a moment later is drawn together with its page

Apps, Machines and Agents drew their rows first. A tenth of a second later the
states, the names of AIs and "used by" came in and pushed everything down.
`useDrawnTogether` holds the page back until they are there, but never longer
than a moment nobody notices. A `Spinner` shows itself only when something takes
longer, so nothing flashes up on the way.

Enforced by:
- `src/frontend/hooks/useDrawnTogether.ts`
- `__tests__/frontend/hooks/useDrawnTogether.test.tsx`
- `scripts/lots-of-data-acceptance.test.mjs`
