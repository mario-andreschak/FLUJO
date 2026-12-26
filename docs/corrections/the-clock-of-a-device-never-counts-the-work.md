# The clock of a phone or browser never counts how long the work takes

A phone whose clock was ten minutes off said "Working for 11 min" after one minute, or
counted from a minus. FLUJO says its own time on the change stream, in the first word and in
every ping. A page counts with `serverNow` or `useServerNow`, and compares with times from the
server only through them.

Enforced by:
- `__tests__/frontend/chat/talk/steps.test.tsx`
- `serverNow` in `src/frontend/services/serverClock.ts`
