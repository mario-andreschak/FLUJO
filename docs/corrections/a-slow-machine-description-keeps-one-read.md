# A slow machine description keeps one read running

Callers in one workspace join the same machine description read. Each part
returns its last completed value after six seconds, named as still being read
and not as a problem, while its one read keeps going in the background. A read
that never ends is replaced by a fresh one. A linked machine with an older
complete description stays online with a quiet slow-answer status when a
background read times out, but only while its signed card answers: a closed
laptop runs out of time too, and it is offline.

Enforced by:
- `describeThisMachine` in `src/backend/services/fleet/overview.ts`
- `__tests__/fleet/fleetDescribe.test.ts`
- `__tests__/fleet/overviewControls.test.ts`
- `__tests__/frontend/components/Fleet/MachineDetails.test.tsx`
