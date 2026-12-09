# Persona cleanup leaves aside a failure it already saw instead of stopping again

History cleanup goes back to measuring for a week when it finds a problem. A
record whose cleaned-up form is always invalid, or a Persona that always fails
to read, used to be found again on every hourly run. Each time it reset the
week, so cleanup, lease-history pruning and event-log pruning stayed off for
every Persona in the workspace until a new release (#1673).

Each run stores fingerprints of what failed. A failure the previous run already
saw is left aside: only that record or Persona is skipped, the rest is cleaned
up, and the fingerprint drops off once the failure is gone. Only a new failure
stops cleanup for the workspace. When you add a check that can fail for one
record or one Persona, report it through `Sweep.failure` in
`src/backend/services/enduringAgents/personaRuntimeRetentionRollout.ts` with
its own key, not through a workspace-wide anomaly alone. A record that fails
to save is no anomaly at all: it is left aside at once and tried again on the
next run (#1678).

Enforced by:
- `__tests__/enduringAgents/personaRuntimeRetentionSweep.test.ts`
