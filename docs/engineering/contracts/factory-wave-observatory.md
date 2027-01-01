# FACTORY teams on the page Machines

The page **Machines** lists the teams at work below the machines. Teams a chat
started ([Ultrateam](../../features/ultrateam.md)) need no configuration: they run on FACTORY
boards inside the workspace.

In the same list stand the **FACTORY teams**: FACTORY cloud-lite fleets, teams of
agents on rented machines, each run by FACTORY's fleet operator. Opened, one shows
like a chat's team: whether it is working, resting (all machines off until new work
comes in) or not reporting; every machine (on or off) with its agents, each with
its role (lead, builder, reviewer), its state (working, waiting, asleep while its
machine is off, stuck) and the task it works on; the board in the four columns
*To do*, *Doing*, *In review* and *Accepted* with each task's checklist and round;
the agents' latest messages to each other; and the operator's latest notes. While
a team rests, its board is the one seen last, with that time. It refreshes every
10 seconds while a team works, every 30 seconds otherwise.

## Changing a FACTORY team (#1817)

When FLUJO holds the fleet server's **control token**, the owner changes each team
right in its details. Every change is a request to the fleet's operator (FACTORY
`FLEET_OPERATOR.md`, "The control door"); the details show it as waiting, then done,
failed or refused with the operator's own words (the operator takes requests about
once a minute), and the operator's notes say who made it.

- **Pause** (it says who paused it and since when) and **Resume**.
- **Size, goal and AI models**: the planned number of machines; parked machines are
  counted, and a machine that keeps failing says so and offers **Start mN again**.
  The reasoning efforts the team's model offers. Which FLUJO fallback policy the
  models come from (for the Velita swarm `policy/velita-swarm`), its models, and
  **Edit the list**, which opens that policy on AI models. The goal (up to 4,000
  characters); every team lead is told once.
- **Work queue**: the issues in the order the team takes them (the priority set
  here first, then the others on its board). Drag, or **Earlier** and **Later**, to
  reorder, or put an issue number first. **Hold new work** / **Take new work**. The
  label that hands an issue to the team is shown, with **New issue** when the
  team's repository is known.
- **Board**: per task its issue, **Cancel** and **Retry with a fresh team**, where
  the operator says the task can take them.

Without a control token the details are only to look at and say so. A button the
team cannot take now is greyed out with the operator's reason (for example "The
fleet is paused: resume it first").

## Setting it up

Run FACTORY's fleet view server on the same machine as FLUJO, one server for any
number of fleets (FACTORY `FLEET_OPERATOR.md`, "On a screen: the fleet view"); the
control token file is optional and turns on the control door:

```text
factory operator present --fleet velita-a=/data/home/swarm/fleet --fleet velita-b=/data/home/swarm-b/fleet --token-file <viewer> --control-token-file <control> --port 4344
```

Then tell FLUJO where it is, either way:

- **In the app**: Settings → Running and limits → Helpers from
  outside → *FACTORY connection* (also Machines → "…", once there is a FACTORY team): the address
  (`http://127.0.0.1:<port>/v1/fleets`, or an `https://` address ending in
  `/v1/fleets`), the viewer token, the control token, who changes are made in the
  name of, and per fleet its model list (`policy/<name>`) and GitHub repository
  (`owner/name`). The tokens are stored encrypted like model keys and never shown
  again; leaving one empty keeps it. A new address needs the viewer token again, so
  a stored token never goes to an address it was not entered for. The generic
  storage route cannot read or write this setting.
- **Environment** (used while no setting is saved):

```text
FACTORY_FLEETS_URL=http://127.0.0.1:4344/v1/fleets
FACTORY_FLEETS_TOKEN=<the viewer token>
FACTORY_FLEETS_CONTROL_TOKEN=<the control token>   # optional
FACTORY_FLEETS_BY=<who changes are made in the name of>   # optional
```

### Who may change a fleet

`/api/factory-observatory/fleets` (`POST` a change, `PUT` the connection) is the
first route that **changes** something and also accepts the owner's sign-in gate.
A change is accepted only from FLUJO's own page: the body must be
`application/json` with the header `X-Flujo-Owner-Action: 1`, and when the browser
says where the request comes from (`Sec-Fetch-Site`), it must be `same-origin`.
On the machine itself the strict loopback rule applies as for every local-only
route. Through the gate, the gate proof is needed **and** `Sec-Fetch-Site:
same-origin`: the gate rewrites Host and Origin to `localhost` and a browser sends
the gate's sign-in along with a request another site starts, so only what the
browser itself reports can tell the owner's page from another site. FLUJO adds who
made the change (`by`) itself; the browser cannot set it. Tests:
`__tests__/utils/http/ownerWrite.test.ts`, `__tests__/backend/services/factory/fleetsRoute.test.ts`.

The page **Machines** shows the durable swarm controlled by a FACTORY on this
computer as one entry among the teams, with its cells and tasks. The page Automations
shows FLUJO's planned executions, flows, and automation relationships. A FLUJO
automation is not treated as a FACTORY worker cell.

Run FACTORY's authenticated presentation server on the same machine as FLUJO,
then set these **server-side** environment variables before starting FLUJO:

```text
FACTORY_OBSERVATORY_URL=http://127.0.0.1:4343/v1/snapshot
FACTORY_OBSERVATORY_ID=<the configured factory ID>
FACTORY_OBSERVATORY_TOKEN=<the presentation viewer token>
```

The URL must be an explicit `127.0.0.1` FACTORY snapshot endpoint. The FLUJO
route works only in localhost exposure mode from a loopback request, or through
the owner's sign-in proxy (below). It validates
the FACTORY ID and cell hierarchy, then sends a limited read-only projection to
the browser. The bearer is never included in the response. Missing configuration
or an unavailable source appears as an explicit state in its details; prior
data is labeled stale when refresh fails. The view does not issue FACTORY commands
or provision workers.

## A FLUJO on a server, behind its owner's sign-in

A FLUJO kept in localhost mode on a server, reachable only through a password
gate in front of it (for example Caddy with basic auth that rewrites Host and
Origin to `localhost`), can show this view to its signed-in owner. Give FLUJO
`FLUJO_OWNER_GATE_TOKEN` (a random value of at least 32 characters) and let the
gate add it after the sign-in, replacing any such header a visitor sent:

```text
reverse_proxy 127.0.0.1:4200 {
    header_up X-Flujo-Owner-Gate {$FLUJO_OWNER_GATE_TOKEN}
    ...
}
```

Whoever signed in there counts as the person at FLUJO's computer, so agents with
memory, meetings and machines work, too. Reading needs the key. A change also needs
`Sec-Fetch-Site: same-origin`: a browser sends the gate's sign-in along with a
request another site starts. What belongs to the computer itself stays closed: its
screen and the key that opens every workspace. The FACTORY tokens stay on the
server, and in network or public exposure mode the header is ignored. Tests:
`__tests__/utils/http/ownerGate.test.ts`.
