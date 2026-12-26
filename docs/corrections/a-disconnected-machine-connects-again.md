# A disconnected machine connects again without an invitation

Disconnecting a machine can be taken back for 30 days, from "Recently deleted" on the page Machines and from every place that says that it is missing. The record of the link stays with its key (`ended` in `linkStore.ts`), so both machines still know each other. Only when the other side has cut the connection itself does it need an invitation, and then FLUJO says so.

Enforced by:
- `__tests__/fleet/fleetLink.test.ts`
