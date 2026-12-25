# What arrives by itself never takes a button away between press and release

On the page of an app, the lists of tools, views and files arrive a moment after the rest and move everything below
them. When that happened between press and release, the button slid away, the browser sent no click, and "Others may
use it" did nothing. The scripted pilot met this on December 25, 2026.

`useSteadyWhilePressed` keeps the last value while a mouse button or finger is down. Use it for a value that loads by
itself and has buttons below it, in the hook that loads it.

Enforced by:
- `__tests__/frontend/hooks/useSteadyWhilePressed.test.ts`

Verified by:
- `e2e/features/apps.spec.mjs` (the lists arrive while the button is down)
