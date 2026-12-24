# The access key of an outside agent goes only where the person sent it

An agent's card names the address that answers. A card that named another address, or a
redirect, could have led the key and the chat to a stranger. FLUJO now names that address and
sends nothing there until the person agrees (`A2AOtherAddressError`). An agent moved to
another site needs its key again, and a redirect is never followed with the key.

Changes to a saved agent take turns and read the saved list again, so a slow check never
brings back an agent the person removed meanwhile.

Enforced by:
- `__tests__/a2a/a2aRoutes.test.ts`
- `__tests__/a2a/a2aClient.test.ts`
- `A2AOtherAddressError` in `src/backend/services/a2a/agentCard.ts`
- `changeAgents` in `src/backend/services/a2a/peers.ts`
