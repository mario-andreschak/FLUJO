# A click shows at once where it leads

On a slow line a click on "Automations" changed nothing for five seconds, not
even the marked entry in the column, and FLUJO seemed to hang. The frame fetched
nine pages at once, so the one that was clicked waited behind them. From the
click on the entry is marked and the head of the new page (`ComingPage`) stands
in the place of the old one, unless the page is there sooner. A new page in the
column says its title, lead and margins in `ui/places.ts`, and a page inside
another one says its own there under `inside`: "All numbers" once began with the
head of "Usage". It needs no `Suspense` or loading file of its own.

Pages are fetched ahead by `usePagesAhead`, one after the other and only while
the line is quiet. A link with `prefetch` would go around that.

Enforced by:
- `__tests__/frontend/components/mainPart.test.tsx`
- `__tests__/frontend/hooks/usePagesAhead.test.tsx`
- `e2e/features/app-frame.spec.mjs`
