# Every API route runs in one workspace, or stands on the reviewed list of routes for the whole installation

A route that forgets it reads or writes the wrong person's data. A route for the
whole installation carries the `FLUJO_INSTALLATION_WIDE_ROUTE:` line with its
reason and is named in `INSTALLATION_WIDE` in the test, so somebody looked at it.
A new one was merged without its name there, because `npm run check:routes` did
not run this test (#2105). Now it does, and so does `scripts/test-related.mjs`
when a route changed.

Enforced by:
- `__tests__/workspace/routeCoverage.test.ts` (also in `npm run check:routes`)
