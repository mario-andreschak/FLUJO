# Fleet tools name a machine the way the Fleet page does: the name given to it on this FLUJO first, else the machine's own name

Fleet makes a cloud machine under the name the person chose (for example
`modal-codex`) and shows that name on the Fleet page, but the machine calls
itself by its own name (`modal`). The fleet directory behind `fleet_machines`,
`fleet_start_team` and the "use here" picker used the machine's own name, so an
agent asked to start a team on "modal-codex" was told no such machine exists.
The directory now uses the link's local name first, like the Fleet page.

Enforced by:
- `__tests__/fleet/fleetWakeOnUse.test.ts`
