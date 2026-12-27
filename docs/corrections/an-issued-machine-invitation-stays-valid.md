# An issued machine invitation stays valid until it expires or is used

Making more invitations never closes one that a person may already have sent.

Enforced by:
- `__tests__/fleet/fleetInvites.test.ts`
- `createInvite` in `src/backend/services/fleet/invites.ts`
