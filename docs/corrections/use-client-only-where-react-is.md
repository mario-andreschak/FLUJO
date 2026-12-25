# "use client" stands only in files that use React

In the production build the server cannot call a function from a file marked
"use client": "Attempted to call parseServerConfig() from the server but
parseServerConfig is on the client". Tests that load the source do not notice.
A file in `src/backend`, `src/shared` or `src/utils` that has no React in it
needs no mark; the browser can use it without one.

Enforced by:
- `__tests__/architecture/clientModules.test.ts`
