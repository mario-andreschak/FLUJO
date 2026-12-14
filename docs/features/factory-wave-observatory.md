# FACTORY in the Wave Observatory

The **FACTORY** view first lists the workspace's **chat teams**: every
[Ultrateam](./ultrateam.md) started from a chat, with its members, what each is
doing and how far its board is, live while it works and with a link to its chat.
These need no configuration: they run on FACTORY boards inside the workspace.

Next come the **swarm fleets**: FACTORY cloud-lite fleets, swarms of agent teams
on cloud machines, each run by FACTORY's fleet operator. Each fleet shows like a
chat team's card: whether it is working, resting (all machines off until new work
comes in) or not reporting; every machine (on or off) with its agents, each with
its role (lead, builder, reviewer), its state (working, waiting, asleep while its
machine is off, stuck) and the task it works on; the board in the four columns
*To do*, *Doing*, *In review* and *Accepted* with each task's checklist and round;
the agents' latest messages to each other; and the operator's latest notes. While
a fleet rests, its board is the one seen last, with that time. It refreshes every
10 seconds while a fleet works, every 30 seconds otherwise.

Run FACTORY's fleet view server on the same machine as FLUJO, one server for any
number of fleets (FACTORY `FLEET_OPERATOR.md`, "On a screen: the fleet view"):

```text
factory operator present --fleet velita-a=/data/home/swarm/fleet --fleet velita-b=/data/home/swarm-b/fleet --token-file <file> --port 4344
```

and give FLUJO these **server-side** settings:

```text
FACTORY_FLEETS_URL=http://127.0.0.1:4344/v1/fleets
FACTORY_FLEETS_TOKEN=<the same viewer token>
```

The Wave Observatory has a separate **FACTORY** view for the durable swarm
controlled by FACTORY. The existing Playground and Day views continue to show
FLUJO planned executions, flows, and automation relationships. A FLUJO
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
or an unavailable source appears as an explicit state in the FACTORY view; prior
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

Only read-only owner views that opt in accept it (today: this FACTORY view). Every
other local-only route stays loopback-only, the FACTORY tokens stay on the server,
and in network or public exposure mode the header is ignored.
