# Fleet works on a computer without a key store, and says when its keys have only basic protection

Fleet refused to keep any secret where the computer had no key store, no
operator secret file and no `FLUJO_FLEET_SEAL_SECRET`, so its page showed
"FLUJO couldn’t load your fleet. Fleet cannot keep secrets on this machine
yet." on every Linux server, WSL and GitHub's Linux runner (#1936, #1937).
Every Fleet test set `FLUJO_FLEET_SEAL_SECRET`, so none of them ever ran that
path, and the container smoke check always passed one too. Fleet now keeps its
keys with basic protection there, the page says so in the person's language
(also that a workspace password does not cover them), and the keys move to a
key store by themselves once FLUJO notices one. The container smoke check also
starts the image without a sealing secret.

Enforced by:
- `__tests__/fleet/fleetWithoutKeyStore.test.ts`
- `__tests__/fleet/fleetRuntimeKeyProtection.test.ts`
- `__tests__/frontend/components/Fleet/MachinesPage.test.tsx`
- `scripts/smoke-container-image.test.mjs`
- `fleetSecretsView` in `src/backend/services/fleet/sealing.ts`
- `plainFleetProblem` in `scripts/smoke-container-image.mjs`
