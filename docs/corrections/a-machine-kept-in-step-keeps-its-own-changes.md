# Keeping a machine up to date never replaces what was changed there, never wakes it and never sends things back and forth

A copy that repeats itself is a sync in disguise: it can overwrite work on the
other machine, two machines that follow each other can send the same thing for
ever, and a machine that sleeps when idle can be woken by every save. So an item
is replaced only when the other machine still holds what was last sent (both
sides compare fingerprints, never dates or version numbers), the receiver writes
down what it got so it does not return it, and every call is a background call.
Never fall back to the plain copy route for a machine that does not know this
one: that route replaces without looking.

Whatever a machine changes here must show under "Changed by other machines" with
Undo. A new kind of thing that can be kept in step needs a `MachineChangeKind`.

Enforced by:
- `__tests__/fleet/keepInStep.test.ts`
- `receiveInStep` in `src/backend/services/fleet/receiveInStep.ts`
- `noteItemSave` in `src/backend/services/fleet/machineChanges.ts`

Verified by:
- `scripts/fleet-two-machines.mjs`
