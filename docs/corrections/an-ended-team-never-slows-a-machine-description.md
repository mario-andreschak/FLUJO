# An ended team never slows a machine description

When an AI team finishes or stops, save the Fleet summary before its board
closes. Machine descriptions must use that saved summary without reopening the
board. A record from before saved summaries existed may read its board once,
save the result and use it from then on. A running team's summary must not read
messages or event history.

Enforced by:
- `fleetSummary` in `src/backend/services/ultrateam/teamStore.ts`
- `__tests__/fleet/swarms.test.ts`
- `__tests__/ultrateam/teamRunner.test.ts`
