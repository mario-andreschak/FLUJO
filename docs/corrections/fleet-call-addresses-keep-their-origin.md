# Fleet code builds the address of a call with `urlOn(origin, path)`, never by resolving or pasting a path onto it

The fleet listener passed calls to FLUJO with `new URL(`${url.pathname}${url.search}`, origin)`
(code scanning alert #503). Resolving a path against an origin lets `//host/x`,
`/\host` or `http://host/x` replace the host, port and protocol, so the call
was safe only because a check somewhere else allowed six exact paths. The view
server and the redirect rewriting had the same pattern, and `/.//host/x`
resolves to the path `//host/x`, which a browser reads as another site.

Pasting an address and a path together as text (`${origin}${path}`,
`origin + path`) has the same flaw: it is safe only while every path starts
with `/`, and a path such as `@host/x` or `.host/x` changes the host. The
calls in `dispatch.ts`, `inbox.ts` and `routes.ts` did this; a fixed `/`
written right after the address (`${origin}/api/...`) or a constant path
defined in the same file is fine.

`urlOn(origin, path)` takes protocol, host and port from the origin alone and
sets the path and query as path and query. A path is read (never called) by
resolving it against a fixed base on a `.invalid` host, which no call reaches.
`normalizeFleetPath` refuses a path that resolves to `//…`.

Enforced by:
- `flujo/fleet-target-from-fixed-origin`
- `__tests__/fleet/fleetTargetUrl.test.ts`
- `__tests__/fleet/fleetListener.test.ts`
- `__tests__/fleet/fleetOpen.test.ts`
- `__tests__/fleet/fleetScopes.test.ts`
- `urlOn` in `src/backend/services/fleet/targetUrl.ts`
