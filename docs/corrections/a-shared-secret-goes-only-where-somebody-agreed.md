# A shared secret goes only where somebody who may see keys agreed

In a team, members work with shared values they cannot read. So the place matters as much as the value: an app, an AI
model or an outside agent at a new address gets a secret one only after a yes from the owner or an admin.

`resolveGlobalVars` cannot be called without saying where the text goes, so a new use cannot leave the question out.
Saving calls `placesChosen`: what somebody who may see keys saves is agreed to by that, everything else waits for one
answer. The sign-in and the own secret of an app do not follow it to another address either.

What was in use when FLUJO learned this counts as agreed, so nothing that worked stops.

Enforced by:
- `resolveGlobalVars` in `src/backend/utils/resolveGlobalVars.ts`
- `placesChosen` in `src/backend/services/sharedValues/agreedPlaces.ts`
- `updateServerConfig` in `src/backend/services/mcp/serverConfigUpdate.ts`
- `__tests__/accounts/sharedValuePlaces.test.ts`
