# Who calls a container is read from the connection, never from what the caller wrote

Outside of Docker FLUJO listens on 127.0.0.1, so a caller is at this computer. In a container it listens to all, and
`x-forwarded-for` holds whatever the caller wrote there. `src/backend/services/security/containerCallers.ts` adds the end of
the connection itself behind it. A call through a port of Docker counts as this computer only when `docker-compose.yml` says
that the port is bound to 127.0.0.1, the port is not found open, and the call comes from Docker's own end of the network,
names localhost and has the same origin. Ask `assertLocalRequest`; never read these headers in a route.

Enforced by:
- `__tests__/security/containerCallers.test.ts`
- `scripts/smoke-container-image.mjs`
