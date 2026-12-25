# What came first is never read from the computer's clock

The clock can be set back while FLUJO runs: a computer that starts with a wrong
time, a virtual machine, two systems on one PC. Then a check that failed before
looks newer than every later call, and a machine that is there stays away until
the clock has caught up. Compare moments with `performance.now()`, or number
them as `startRelayCall` does. `Date.now()` is for times a person sees.

Waiting times count too. An address was left out for ten minutes by the clock,
so with a clock set back an hour it was left out for an hour and ten minutes.
The files that decide how a machine is reached may not use `Date.now()` at all.

Enforced by:
- `no-restricted-properties` for the files named in `eslint.config.mjs`
- `__tests__/fleet/fleetRoutes.test.ts`
- `__tests__/fleet/fleetManyRelays.test.ts`
- `foundAwayAt` in `src/backend/services/fleet/routes.ts`
- `startRelayCall` in `src/backend/services/fleet/relayPauses.ts`
