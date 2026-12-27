# Safe machine reads try another route after a direct timeout

A direct route or its gateway giving up before a safe read answers does not hide another working route.

Enforced by:
- `__tests__/fleet/fleetManyRelays.test.ts`
- `postRpc` in `src/backend/services/fleet/client.ts`
