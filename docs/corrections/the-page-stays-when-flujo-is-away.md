# Without a connection the page stays, says so and goes on by itself

A touch on "Apps" while the phone had no connection ended on the browser's error
page, and elsewhere an old state stood there as if it were new. A page asked for
now waits until FLUJO answers (`useOffline` in `next.config.mjs`). `reach` knows
within about five seconds whether FLUJO answers this window, `NotReachedNotice`
says it above every page, and `onCameBack` wakes what waited. Use these instead
of another check or another sentence on one page.

Enforced by: `__tests__/frontend/components/reach.test.tsx`, `__tests__/frontend/components/chatStore/following.test.ts`, `e2e/features/app-frame.spec.mjs`
