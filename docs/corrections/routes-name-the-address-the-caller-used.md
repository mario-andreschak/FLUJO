# An API route that names its own address asks `requestOrigin`, never the request URL

Behind a proxy, in a container or on another machine the request URL holds the
address FLUJO listens on inside, such as `http://0.0.0.0:4200`. The card of the A2A
server and the return address of a sign-in were built from it, so another program and
the browser were sent to an address that exists only on that machine. `requestOrigin`
reads the host the caller used and whether the way there was encrypted.

Enforced by:
- `flujo/route-origin-through-helper`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/registry/routes.test.ts`
