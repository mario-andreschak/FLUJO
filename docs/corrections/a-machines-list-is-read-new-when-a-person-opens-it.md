# A machine's list is read new when a person opens it

What a machine has is described from a copy that is up to 15 seconds old, which
is fine for pages that look every half minute. A person who comes back from
that machine looks once, so the old copy would stay on the screen. That read
asks for a new description (`?refresh=1`). Writers do not mark the copy as out
of date for this: each one would have to remember it, and the mark also throws
away reads that are still running.

Enforced by:
- `describeThisMachine` in `src/backend/services/fleet/overview.ts`
- `__tests__/fleet/fleetDescribe.test.ts`
- `__tests__/fleet/fleetWakeOnUse.test.ts`

Verified by:
- `scripts/fleet-meetings-real.mjs`
