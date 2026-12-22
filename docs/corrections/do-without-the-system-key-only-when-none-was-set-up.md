# Do without the system key only when this data folder never set one up

Fleet first decided whether it could use basic protection from
`getSystemKeyStatus().keptIn`, which is `null` both when no system key exists
and when `keys/system-key.json` is damaged. With a damaged record and a working
keyring, Fleet sealed new secrets with the published password and its identity
error advised moving `machine.json` away, which unlinks every machine. A
damaged record still means a key existed. Code that falls back when the system
key does not answer asks `systemKeyWasSetUp()` and waits when it says yes; a
protection the fleet key was moved to (an operator secret file,
`FLUJO_FLEET_SEAL_SECRET`) is waited for the same way.

Enforced by:
- `__tests__/fleet/fleetWithoutKeyStore.test.ts`
- `systemKeyWasSetUp` in `src/utils/encryption/systemKey.ts`
