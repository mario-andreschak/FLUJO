# A record still in use is skipped, never a reason to stop all cleanup

Persona history cleanup never rewrites a record that unfinished work still uses.
It used to also treat finding one as an anomaly, which sent the whole workspace
back to measuring only for a week. While one piece of work ran for longer than
that, every hourly sweep found the record again, so cleanup, lease-history
pruning and event-log pruning stayed off for every Persona in the workspace
(#1670).

Leave such a record for a later sweep and clean up the rest. It gets cleaned up
by itself once its work ends. Keep anomalies for problems that mean cleanup
itself may be wrong (an invalid cleaned-up record, an error, unusual volume),
not for normal states that last as long as the work does.

Enforced by:
- `__tests__/enduringAgents/personaRuntimeRetentionSweep.test.ts`
