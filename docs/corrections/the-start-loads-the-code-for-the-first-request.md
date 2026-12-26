# The start loads the code for the first request

Next builds `src/instrumentation.ts` apart from the pages and routes, so all of FLUJO's code was loaded twice: once at
the start and again by the first request, which held everybody up for more than half a second. `shareCodeWithTheStart` in
`next.config.mjs` builds both alike, so a route finds what the start has loaded.

Enforced by:
- `__tests__/config/nextConfig.test.ts`
- `shareCodeWithTheStart` in `next.config.mjs`
