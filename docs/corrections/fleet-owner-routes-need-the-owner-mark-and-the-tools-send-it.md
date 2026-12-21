# Every Fleet route that acts on another machine (ask, copy, use, teams, a team's changes, actions) is an owner write that needs the owner mark, and the agent's fleet tools send that mark on every change

Twice a Fleet route that sends work to another machine ran without the owner
write guard, so any page on another localhost port could post to it, and twice
the fleet tools of the built-in FLUJO tool server called a guarded route
without `X-Flujo-Owner-Action: 1`, so `fleet_power` was always refused (#1894).
The check runs the real routes with the real guard and calls them through the
real tools: every change must pass with the mark and be refused as text/plain,
as JSON without the mark and as a cross-site request.

Enforced by:
- `__tests__/fleet/fleetToolsAgainstRoutes.test.ts`
- `__tests__/mcp/flujoFleetTools.test.ts`
