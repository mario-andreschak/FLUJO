# What came first is never read from the computer's clock

The clock can be set back while FLUJO runs: a computer that starts with a wrong
time, a virtual machine, two systems on one PC. Then a check that failed before
looks newer than every later call, and a machine that is there stays away until
the clock has caught up. Compare moments with `performance.now()`, or number
them as `startRelayCall` does. `Date.now()` is for times a person sees and for
waiting times that may be off once.

Enforced by:
- `__tests__/fleet/fleetManyRelays.test.ts`
- `foundAwayAt` in `src/backend/services/fleet/routes.ts`
- `startRelayCall` in `src/backend/services/fleet/relayPauses.ts`
