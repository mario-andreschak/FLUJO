# What FLUJO tells a view about its surroundings names only what changed

In a dark FLUJO the files and the browser turned light as soon as they were told
their size: they took a notice without a theme as "the theme is light". The
language they were told was that of the web browser, not the one chosen in FLUJO.

A view keeps what a notice does not name (`ui/notifications/host-context-changed`).
`McpAppFrame` tells it the theme and the language of FLUJO, and again when one of
them changes.

Enforced by:
- `__tests__/frontend/appViews/ownViews.test.ts`
- `__tests__/frontend/components/McpAppOwnerHandshake.test.tsx`
