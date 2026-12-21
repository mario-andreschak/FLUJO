# A linked machine's work stays marked when FLUJO calls itself: through its own tool server, a team's chat turn and a Persona dispatch

A reviewer found that the block on fleet tools for a linked machine's work was
skipped by one hop: an agent asked `call_mcp_tool` to call `fleet_ask`, the
built-in FLUJO tool server called back into FLUJO as a fresh request, and that
request ran as the person's own (#1894). Team chat turns and Persona runs had
the same gap: whether they counted as a linked machine's work depended on which
call woke them. Every place where FLUJO starts work for itself must take the
mark from whoever started the work (the tool call's `_meta.flujo.fleetCaller`
sent back as `x-flujo-fleet-caller`, the team's `startedByMachine`, the
dispatch's `linkedMachine`), never from the call that happens to run it. The
check drives the real tool server handler into the real route behind the real
wrapper and must see the call refused.

Enforced by:
- `__tests__/fleet/fleetCallerHop.test.ts`
- `__tests__/ultrateam/chatDelivery.test.ts`

Verified by:
- `__tests__/enduringAgents/personaDispatcher.test.ts` (pull request CI skips this folder; run it by name after changing the Persona dispatcher)
