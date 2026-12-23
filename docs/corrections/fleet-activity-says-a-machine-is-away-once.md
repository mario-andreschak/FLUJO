# The Fleet activity list says a linked machine is away once and once more when it is back, never again on every read, and that survives a restart

FLUJO 3.51.0 wrote "M cannot be reached right now" on every read of a switched
off machine, held back only for 30 seconds per problem. Every problem event
also made the Fleet page read the fleet again, so two old desktops filled the
activity list with 14 of its last 100 lines. A problem with a linked machine is
now reported once per change of state (`reportLinkProblem`), its return as a
`machine.reachable` event (`reportLinkReached`), and whether it is away is kept
in `links.json`. Repeating a problem on a timer is not a fix: report the change,
not the check.

Saving work on a machine that is away must never block the calls a person
makes: relay pauses only leave a relay out of status reads, a person's call
still tries it, and a relay that answered only that keys need an encrypted
route is never paused.

The activity list itself and its event ids must survive a restart. Save it in
bounded batches, keep temporary machine-creation progress out of the file, and
start with an empty list when both saved copies are damaged. A timeout is a
separate slow state: say it once, never call the machine away, and say once when
it answers again, including across a restart.

Enforced by:
- `__tests__/fleet/fleetQuietActivity.test.ts`
- `__tests__/fleet/fleetEventsKept.test.ts`
- `__tests__/fleet/relayPauses.test.ts`
- `reportLinkProblem` in `src/backend/services/fleet/reachReports.ts`
- `startFleetEvents` in `src/backend/services/fleet/events.ts`
