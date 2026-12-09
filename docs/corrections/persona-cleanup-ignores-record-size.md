# Persona history cleanup never skips a record because it would not shrink

History cleanup keeps only the newest records of each kind in full (500 mailbox
items, 200 Activities, dispatches and specialist calls) and strips the rest.
It used to skip a record whose cleaned-up form was not smaller: a mailbox item
with a short summary gains a fingerprint, and an Activity with nothing to strip
gains only its marker. Those records stayed detailed forever, so the detailed
count grew without a bound and the 28-day Persona soak failed on every release
(#1658).

A finished record past the limits is cleaned up when nothing unfinished uses it
and its cleaned-up form is valid, whatever its size. Do not add a size, byte or
"worth it" condition to `planRetention` in
`src/backend/services/enduringAgents/retention.ts`.

Enforced by:
- `__tests__/enduringAgents/personaRuntimeRetentionSweep.test.ts`
- `__tests__/enduringAgents/personaRuntimeRetention.test.ts`
