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

The list itself survives a restart too (#1961). Only lines a person sees are
saved: calls between machines and the steps of making one never take their
place. A history that cannot be read never stops Fleet, and is never written
over. A timeout is not "away": it is said once, and once more when the machine
answers again, also across a restart. Only the kind of request that was too slow
says so: a machine that is quick for everything else otherwise filled the list
with "answers again" and "did not answer in time" by turns.

Enforced by:
- `__tests__/fleet/fleetQuietActivity.test.ts`
- `__tests__/fleet/fleetEventsKept.test.ts`
- `__tests__/fleet/fleetWithoutKeyStore.test.ts`
- `__tests__/api/fleetEventsRoute.test.ts`
- `__tests__/mcp/sandboxShutdownPaths.test.ts`
- `__tests__/fleet/relayPauses.test.ts`
- `reportLinkProblem` in `src/backend/services/fleet/reachReports.ts`
- `startFleetEvents` in `src/backend/services/fleet/events.ts`
