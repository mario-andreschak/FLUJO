# Fleet calls on the home network are encrypted to the other machine's own key, and nothing is sent before that key is proved

Calls on the home network used to be plain http, so keys, logins and screens
needed Tailscale or a tunnel (#1915). They now run over TLS with the key each
machine already has. Turning the certificate check off (`rejectUnauthorized:
false`) and looking at the certificate later is not the same: the request may
be on its way by then. Give the call the other machine's key instead
(`peerKeyAt`), and the transport trusts that key and nothing else.

A FLUJO never falls back to plain http for a call when the encrypted address
fails. Only the signed card is read that way, to learn that an older version
runs there again.

Enforced by:
- `__tests__/fleet/fleetListener.test.ts`
- `__tests__/fleet/fleetRoutes.test.ts`
- `__tests__/fleet/fleetLink.test.ts`
- `peerKeyAt` in `src/backend/services/fleet/inbox.ts`
- `machineIssuer` in `src/backend/services/fleet/machineCertificate.ts`
