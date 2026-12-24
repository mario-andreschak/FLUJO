# Creating a Fleet app never overwrites another app that already has its saved name

Two linked machines can have the same name, and a hand-made app can already use
the key Fleet would generate. The Fleet app is created only under a free key;
a simultaneous save that claims it first is kept while Fleet reloads and picks
another key.

Enforced by:
- `__tests__/fleet/fleetUseHere.test.ts`
- `freeServerKey` in `src/backend/services/fleet/fleetServerNames.ts`
