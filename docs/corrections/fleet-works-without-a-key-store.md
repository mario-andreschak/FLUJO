# Fleet works on a computer without a key store, and says when its keys have only basic protection

Fleet refused to keep any secret where the computer had no key store, no
operator secret file and no `FLUJO_FLEET_SEAL_SECRET`, so its page showed
"FLUJO couldn’t load your fleet. Fleet cannot keep secrets on this machine
yet." on every Linux server, WSL and GitHub's Linux runner (#1936, #1937).
Every Fleet test set `FLUJO_FLEET_SEAL_SECRET`, so none of them ever ran that
path. Fleet now gives its keys the basic protection FLUJO gives every saved key
on such a computer, the page says so in the person's language, and the keys
move to a key store by themselves once one appears. A key the system store
already keeps is waited for, never replaced by basic protection.

Enforced by:
- `__tests__/fleet/fleetWithoutKeyStore.test.ts`
- `__tests__/frontend/components/Fleet/FleetPage.test.tsx`
- `fleetSecretsView` in `src/backend/services/fleet/sealing.ts`
