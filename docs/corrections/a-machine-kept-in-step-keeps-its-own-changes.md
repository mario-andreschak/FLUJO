# Keeping a machine up to date never replaces what was changed there, never wakes it and never sends things back and forth

A copy that repeats itself is a sync in disguise: it can overwrite work on the
other machine, two machines that follow each other can send the same thing for
ever, and a machine that sleeps when idle can be woken by every save. So an item
is replaced only when the other machine still holds what was last sent (both
sides compare fingerprints, never dates or version numbers), the receiver writes
down what it got so it does not return it, and every call is a background call.
A key counts as changed there as long as no key of this machine was agreed on
with it: switching on keys, or an empty key here, never replaces one a person
entered there. A copy without keys, by hand or by itself, removes no key either:
`withKeysOf` puts the keys of this machine into what arrived, or says that one has
no place in it, and then only "Replace there" goes on. Both machines fingerprint an item in the shape it travels in
(`copyShape.ts`), and a lost answer must never look like a change made there. Nor may the sender's
older word win over what the receiver wrote down: that brought back what a person had
just taken back.
Never fall back to the plain copy route for a machine that does not know this
one: that route replaces without looking.

Whatever a machine changes here must show under "Changed by other machines" with
Undo. A new kind of thing that can be kept in step needs a `MachineChangeKind`.

Enforced by:
- `__tests__/fleet/keepInStep.test.ts`
- `withKeysOf` in `src/backend/services/fleet/inStepItems.ts`
- `losesKeys` in `src/backend/services/fleet/inStepItems.ts`
- `receiveInStep` in `src/backend/services/fleet/receiveInStep.ts`
- `noteItemSave` in `src/backend/services/fleet/machineChanges.ts`

Verified by:
- `scripts/fleet-two-machines.mjs`
