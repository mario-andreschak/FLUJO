# Persona cleanup leaves aside a record that fails to save, instead of stopping

A record whose cleaned-up save always failed sent the whole workspace back to
measuring. Measuring runs never write, so the failure came back only once
cleanup switched on again, a week later, and cleanup ran about one hour a week
(#1678). The first failed write also stopped the rest of its collection.

A failed save leaves its record old or cleaned up, never half-written, so it
is no reason to stop. `executeRetentionPlan` in
`src/backend/services/enduringAgents/retention.ts` keeps writing after a
failure and reports the record in `failedIds`. The sweep leaves it aside, logs
it once, and tries it again on every run that may write; measuring runs keep
its fingerprint. Only a new file-system error stops the collection, until the
next run. Keep the set-aside list out of the state that every write
reads: it is stored on its own and holds only what failed in the last run.

Enforced by:
- `__tests__/enduringAgents/personaRuntimeRetentionSweep.test.ts`
