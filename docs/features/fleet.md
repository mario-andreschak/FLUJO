# Fleet: all your FLUJOs, machines and swarms in one place

Status: in development (epic #1894). This page is the design contract for the
Fleet work. Code that differs from it must change this page in the same pull
request.

## What the person gets

Fleet is a top-level page (`/fleet`). It shows every machine that belongs to
the person as one navigable map:

- **This FLUJO** in the middle.
- **Other FLUJOs** the person linked: desktop installs, Docker containers and
  cloud FLUJOs on Modal, RunPod and Fly.
- **Swarms** on any of them: chat teams (Ultrateam) and FACTORY cloud fleets,
  drawn as constellations of agents around the machine that runs them.
- **Live activity**: messages and tool calls pulse along the links; sleeping
  machines are dimmed; failing ones glow red with the reason next to them.

From the map the person can:

1. **Add a machine**
   - *Another FLUJO*: open Fleet on that FLUJO, press "Invite a machine" and
     paste the invite link here (or scan the QR code). Both sides show the
     same four words so the person can see they are linking the right pair.
   - *A cloud FLUJO*: pick Docker, Modal, RunPod or Fly, a size and a power
     mode (always on, or sleep when idle), and which logins, AI models, agents
     and tool servers to copy. FLUJO creates the machine, links it and copies
     what was picked. Progress shows step by step; a failed step shows the
     provider's own reason and what to do.
2. **Link provider accounts** once (Modal token, RunPod API key, Fly token,
   local Docker). Every key is checked live before it is saved, and a refusal
   says exactly why ("RunPod refused the key: it is read-only. Create a key
   with Read/Write access at runpod.io → Settings → API Keys").
3. **Open a machine** ("impersonate"): the other FLUJO's full UI opens in a
   new window, as if sitting in front of it. Nothing is exposed to the
   internet for this: the view travels through the signed fleet link.
4. **Use what another machine has**: its AI models and agents appear in this
   FLUJO's model picker ("on Studio PC: Claude Haiku"), its tool servers can
   be added as tool servers here, and agents get fleet tools to ask another
   machine's agent, start a team there and check on it.
5. **Control swarms**: pause, resume, add or remove members, change each
   member's AI model and effort, move a member to another machine, hand a
   failed member's work to a fresh agent, read the board and messages, and
   replay the conversation as an animated graph.
6. **Scale machines**: wake, sleep, restart, resize, switch between always on
   and sleep when idle, delete. Cost hints show what each choice costs.
7. **Copy and sync**: copy models, logins, agents and tool servers to a
   machine, and keep chosen kinds in step ("follow this machine").

## Architecture

```
 browser ── /api/fleet/* (owner, same origin) ──► local FLUJO ─┐
                                                               │ fleet link (signed)
                         /api/fleet/protocol/*  ◄──────────────┘  HTTPS direct, or
                                                                  reverse inbox when
                                                                  the caller is behind NAT
```

Code lives in `src/backend/services/fleet/`; shared shapes in
`src/shared/types/fleet.ts`; routes under `src/app/api/fleet/`; the page in
`src/app/fleet/` and `src/frontend/components/Fleet/`.

### Machine identity

- Every FLUJO install has one Ed25519 key pair, created on first use with
  Node's `crypto` and kept in `<data>/fleet/machine.json`. The private key is
  sealed with the install's system key (`utils/encryption/systemKey.ts`); where
  no system key exists it is sealed with a key derived from
  `FLUJO_ENCRYPTION_SECRET`.
- `machineId` = `m_` + the first 26 characters of the base32 SHA-256 of the
  raw public key. It never changes for an install.
- The **machine card** (`FleetMachineCard`) is the public description: id,
  public key, name, kind, FLUJO version, platform, addresses, protocol
  version. A card is signed by its own key.
- Fleet data is installation-wide (`<data>/fleet/`), never inside a workspace
  folder, so backups, snapshots and team copies never carry fleet authority.
  Files are written atomically with a `.bak` copy, like `accounts/store.ts`.

### Pairing

1. Machine B creates an invite: `POST /api/fleet/invites` returns a one-time
   `code` (128 random bits, base32), an `inviteLink`
   (`flujo-fleet:1:<base64url(json{address?, machineId, code})>`), and the
   four-word fingerprint. Invites live 15 minutes, are single use, and at most
   10 are open at a time (older ones are dropped, never refused).
2. Machine A pastes the link: `POST /api/fleet/links {invite}`. A calls B's
   `POST /api/fleet/protocol/pair` with A's card, the scopes A asks for, and
   `proof = HMAC-SHA256(code, "flujo-fleet-pair:v1\n" + A.cardJson + "\n" + B.machineId)`.
3. B checks the code (constant time, single use, not expired), stores the
   link, and answers with its own card and
   `proof = HMAC-SHA256(code, "flujo-fleet-pair:v1\n" + B.cardJson + "\n" + A.machineId)`.
4. A checks B's proof and stores the link. From then on both sides only trust
   signatures by the stored public keys. The code is never used again.
5. When B is not reachable from A (B behind NAT and A in the cloud), pairing
   runs the other way: the invite is created on the reachable side.

Cloud machines created by Fleet are paired automatically: the creating FLUJO
puts a one-time invite into the new machine's environment
(`FLUJO_FLEET_JOIN`), waits for the machine to answer on its public address,
and pairs. The invite expires after 30 minutes and is burned on first use, so
seeing it in a provider console later is harmless.

### Scopes

A link grants scopes in each direction separately (`FleetScope`):

| Scope | Allows the other machine to |
|---|---|
| `read` | see this machine's card, state, resources (names only) and swarms |
| `chat` | start, read and continue chats and agent runs (`/v1/chat/**`) |
| `models` | call models and agents through `/v1/models`, `/v1/chat/completions`, `/v1/responses`, `/v1/messages` |
| `tools` | use tool servers through `/mcp-proxy/**` and `/mcp-flows` |
| `manage` | create, change and delete models, tool servers, agents, personas, meetings and settings |
| `operate` | pause, resume, scale and retask swarms; sleep, wake and restart this machine |
| `logins` | receive copies of logins and keys, and send fresh logins back |
| `impersonate` | open this FLUJO's whole UI |

Own devices of the same person get every scope by default; the person can
narrow them per link. A request outside the granted scopes answers 403
`SCOPE_DENIED` naming the missing scope. The path-to-scope table is
`FLEET_SCOPE_RULES` in `src/backend/services/fleet/scopes.ts`; a path that no
rule names is denied.

### Signed requests

Every peer request carries:

- `X-Flujo-Fleet-From`: caller `machineId`
- `X-Flujo-Fleet-To`: target `machineId`
- `X-Flujo-Fleet-Time`: ISO time (allowed skew ±5 minutes; outside it the
  answer is `CLOCK_SKEW` with both times)
- `X-Flujo-Fleet-Nonce`: 16 random bytes, base64url (kept 10 minutes to refuse
  replays)
- `X-Flujo-Fleet-Signature`: Ed25519 over
  `flujo-fleet-req:v1\n<METHOD>\n<path?query>\n<time>\n<nonce>\n<to>\n<sha256-hex(body)>`

The target checks the link is present and not revoked, the time, the nonce
and the signature, then the scope. Responses are not signed separately: they
come back on the same TLS connection or, on the reverse inbox, inside a signed
reply.

### Transport

- **Direct**: `POST https://<peer>/api/fleet/protocol/rpc` with a
  `FleetRpcRequest` (`method`, `path`, `headers`, `body` base64). The target
  runs the request against **itself** over loopback
  (`http://127.0.0.1:<own port><path>`) and streams the answer back
  (status, headers, then the body as it is produced, so SSE chat streams and
  page assets work).
- **Reverse inbox**: a machine that cannot be reached (a desktop behind NAT)
  keeps `GET https://<peer>/api/fleet/protocol/inbox` open (SSE, signed,
  re-opened every 50 s because RunPod's proxy cuts requests at 100 s). The
  peer queues `FleetRpcRequest`s there; the desktop runs them locally and
  posts `FleetRpcReplyChunk`s to `POST /api/fleet/protocol/reply`. A call to
  a machine with no open inbox fails at once with `PEER_UNREACHABLE` and the
  time it was last seen; it is never queued for later (no replayed changes
  after a reconnect).
- **Relay** (two desktops behind NAT): both keep an inbox open on a shared
  always-on machine; requests carry `relayTo` and stay signed end to end by
  the original caller.
- The loopback call carries `X-Flujo-Fleet-Internal`, an HMAC token over
  `peerId|scopes|expiry` with the install secret in
  `<data>/fleet/internal.key`. `src/proxy.ts` and the route handlers accept it
  as a fleet principal with exactly those scopes, so owner-policy and
  multi-user installs work too.
- `/api/fleet/protocol/*` are protocol routes: they skip the exposure-mode
  Host check and authenticate by signature only. Every other route keeps
  today's rules. A cloud FLUJO therefore stays in **localhost mode**: the
  internet reaches only the signed protocol routes; everything else is
  answered by loopback calls made on behalf of a verified peer.

### Opening another FLUJO (impersonate)

`POST /api/fleet/machines/[machineId]/open` starts (or reuses) a small HTTP
server inside this FLUJO on `127.0.0.1:<free port>`, bound to the host name
`<machineId>.localhost` so its cookies never mix with this FLUJO's. Every
request to it travels through the fleet link to the other FLUJO's root, so
`/_next/*` assets, API calls and live streams work unchanged. The first URL
carries a one-time ticket that becomes a cookie for that host; without it
the server answers 401. The server closes after 30 idle minutes.

### Cloud machines

Provider adapters live in `src/backend/services/fleet/providers/` and share
one interface (`FleetProviderAdapter`): `check(account)`, `create(spec)`,
`status(ref)`, `wake(ref)`, `sleep(ref)`, `restart(ref)`, `resize(ref, size)`,
`remove(ref)`, `logs(ref)`, `costHint(spec)`.

| Provider | Machine | Address | Sleep when idle | Data |
|---|---|---|---|---|
| Docker | container from the official image | `http://127.0.0.1:<port>` | `docker stop` / `start` | named volume at `/data` |
| Modal | Sandbox from the official image, `encrypted_ports` 4200 | Modal tunnel URL | filesystem snapshot, then terminate; wake = new sandbox from the snapshot; always-on sandboxes are renewed the same way before Modal's 24 h limit | snapshot image |
| RunPod | CPU (or GPU) pod from the official image, port `4200/http` | `https://<pod>-4200.proxy.runpod.net` | stop / start (storage still billed; shown) | pod volume at `/workspace` |
| Fly | Machine with an https service and `autostop = suspend` (≤ 2 GB) or `stop` | `https://<app>.fly.dev` | Fly's own autostop; autostart on request | Fly volume at `/data` |

- The image is always the official `ghcr.io/mario-andreschak/flujo:<this
  FLUJO's version>`, pinned by digest when the registry gives one.
- The machine idles to sleep after `idleMinutes` without fleet calls, chats
  or running swarms (sleep-when-idle mode). The desktop wakes it on demand
  before a call and shows "waking up" meanwhile.
- Every provider call has a bounded timeout and is retried on transient
  errors; a refusal keeps the provider's own words in `FleetProblem.detail`.
- Cost hints come from the adapter (`costHint`), never from guesses in the UI.

### Provider accounts

Stored installation-wide in `<data>/fleet/accounts.json`, every secret
encrypted with the same sealing as the machine key; secrets never reach the
browser. `POST /api/fleet/accounts` checks the key with the provider before
saving and returns a `FleetProblem` on refusal. Modal reads
`MODAL_TOKEN_ID`/`MODAL_TOKEN_SECRET` or the active `~/.modal.toml` profile as
an offered import (the person confirms). Docker needs no key; its check says
whether Docker is running.

### Copying logins, models and tool servers

`POST /api/fleet/machines/[machineId]/copy` sends the chosen items over the
link (scope `logins` for secrets, `manage` for the rest). The receiver stores
them through its own stores, so encryption stays per machine.

- **API keys, models, tool servers (with their environment), agents**: copied
  as they are. Tool servers that need a program not on the target are
  reported per server, never silently dropped.
- **Claude (`claude setup-token` saved as a model key)**: copied only between
  the person's own linked machines, with a notice that it is the person's own
  subscription.
- **Codex ChatGPT login**: one machine is the login's **home** (the one that
  copied it). Machines receive a copy; whenever a copy is refreshed on any
  machine, the new login is sent back to the home and from there to every
  other copy, so no copy is left holding a used refresh token. Copies never
  refresh on a timer of their own.
- **Antigravity (agy)**: never copied (Google's terms;
  `docs/corrections/antigravity-never-touch-agy-credentials.md`). The UI offers
  "Sign in on that machine" through the impersonated UI instead.

### Swarms across machines

- Ultrateam members get `machineId` (default: this machine), `model` and
  `effort`. A member on another machine runs its turns there through
  `/v1/chat/conversations` over the link; its board tools come back to this
  machine's board through the link (`/api/ultrateam/[teamId]/board`).
- Members can be added, removed, given another model, effort or machine, or
  "replaced" (a fresh agent takes over the same board seat, which is how a
  failed member's work moves on, #1880).
- The team view has tabs **Members**, **Board**, **Messages** and **Graph**
  (an animated replay of the team's messages, #1870).
- FACTORY cloud fleets keep their existing control door
  (`services/factory/fleetControl.ts`) and appear on the same map.

### Agent tools

The built-in FLUJO tool server gains: `fleet_machines` (list machines and
what they offer), `fleet_ask` (run an agent or model on a machine and return
its answer), `fleet_start_team` (start a team on a machine), `fleet_team`
(status, message, pause, resume, stop), `fleet_power` (wake or sleep a
machine). They call this FLUJO's own `/api/fleet/*` routes.

### Errors

Every failure is a `FleetProblem { code, message, detail?, action?, at }`.
`message` is plain language for the person; `detail` keeps the provider's or
peer's own words; `action` says what to do next. Nothing is swallowed: the
UI shows each problem where it happened (on the machine, the account or the
step).

## Provider rules followed

- Anthropic: the Claude login is the person's own and runs the unmodified
  Claude Code program on the person's own machines.
- OpenAI Codex: one refreshing home per login (see above); the app-server is
  never exposed, it runs over stdio inside FLUJO.
- Google Antigravity: never copied; agy is used as an agent that calls FLUJO
  tools, never as a raw model endpoint.
- Modal: sandboxes renewed through filesystem snapshots before 24 h.
- RunPod: the proxy address is public, so FLUJO answers there only to signed
  fleet requests; secrets are never written to volumes in plain text.
- Fly: suspend only for machines up to 2 GB; larger machines stop.

## Tracked separately in the epic

- Finding your FLUJOs through the GitHub or Google account of the package
  registry, with one-click linking (#1891).
- Following another machine's settings, models and tool servers (#1892).
  Two-way merging of one chat edited on two machines is not planned; chats
  can be opened remotely, copied and moved.

## Code map

| Module (`src/backend/services/fleet/`) | What | Issue |
|---|---|---|
| `errors.ts` | `FleetError`, `fleetProblem`, `problemFrom` | all |
| `sealing.ts` | `sealFleetSecret`, `openFleetSecret` (machine key, accounts, copied logins) | all |
| `events.ts` | live fleet events for the page | all |
| `identity.ts`, `links.ts`, `invites.ts`, `signing.ts`, `scopes.ts`, `client.ts` (`fleetFetch`), `protocol/*`, `inbox.ts`, `internalAuth.ts`, `overview.ts`, `open.ts` | identity, pairing, signed calls, reverse inbox, scopes, overview, opening another FLUJO | #1883, #1884 |
| `accounts.ts`, `machines.ts`, `providers/{docker,modal,runpod,fly}.ts`, `power.ts` | provider accounts, cloud machines, sleep when idle | #1885, #1886 |
| `copy.ts`, `receive.ts`, `loginRoaming.ts`, `use.ts` | copying items and logins, using another machine's models and tools | #1887, #1884 |
| `swarms.ts` + `services/ultrateam/*` | swarm summaries, members across machines | #1889 |
| `mcp-servers/flujo/src/fleet*.ts` | agent tools | #1890 |
| `src/frontend/components/Fleet/*`, `src/app/fleet/*`, `src/frontend/i18n/catalogs/fleet.ts` | the Fleet page | #1888 |

Other modules call each other only through the exported functions of these
files (`listLinks`, `getLink`, `createInvite`, `linkWithInvite`, `updateLink`,
`unlink`, `fleetFetch`, `fleetJson`, `readFleetPrincipal`, `localOrigin`,
`listAccountViews`, `ensureAwake`, `describeManaged`, `noteActivity`,
`listFleetSwarms`, `recordFleetEvent`, `sealFleetSecret`, `openFleetSecret`).

### Addresses of cloud machines

`identity.ts` builds this machine's `addresses` from `FLUJO_FLEET_PUBLIC_URL`
(comma separated); on RunPod, where the address is known only after the pod
exists, from `RUNPOD_POD_ID` as `https://<RUNPOD_POD_ID>-4200.proxy.runpod.net`.
The kind comes from `FLUJO_FLEET_KIND` (`docker`, `modal`, `runpod`, `fly`),
otherwise `desktop`.

### Team API used across machines (#1889, #1890)

- `POST /api/ultrateam` `{goal, members[{name, role, model?, effort?, machineId?, instructions?}], checklist?, title?, conversationId?}`
  starts a team without a chat command and answers `{teamId, conversationId}`
  (a new chat is created when no `conversationId` is given).
- `PATCH /api/ultrateam/[teamId]` actions: `pause`, `resume`, `stop`,
  `message {text}` (to the lead), `add-member {member}`, `set-member {name,
  model?, effort?, machineId?, instructions?}`, `replace-member {name, model?,
  effort?, machineId?}`, `retire-member {name}`.
- `GET /api/ultrateam/[teamId]/events?after=<cursor>&limit=<n>` pages the
  team's whole event history for the Messages and Graph tabs.
- `GET /api/ultrateam/models[?machineId=]` lists the AIs a member can use on
  this machine, or on a linked machine through the link, each with the
  efforts that AI offers (`UltrateamModelChoice`).

### Seats, fresh agents and failed members (#1880)

- A member is a seat on the team's FACTORY board: its name, role and tasks.
  The agent in the seat is one child conversation. `replace-member` (or the
  `team_member` tool with `action: "replace"`) gives the seat a fresh child
  conversation; the board still knows the seat by its name, so the new agent
  goes on with the seat's open task. Earlier agents are kept in
  `formerOccupants` and stay readable.
- A new AI or machine for a member also brings a fresh agent at its next
  turn, because a conversation keeps the AI it started with. A new effort or
  new instructions apply to the same conversation from its next turn; the
  effort reaches the run as `modelOverrides.reasoningEffort`.
- After 3 failed turns in a row (waits between them double from 30 seconds
  to at most 10 minutes) the seat gets one fresh agent automatically. When
  that agent also fails 3 times in a row, the member is shown as failed with
  its last error, the lead's chat gets a note naming
  `team_member {action:"replace"}`, and the rest of the team goes on.
- `retire-member` takes only a builder with no open task; the answer for a
  member that owns open work says to replace it instead. The lead, the one
  reviewer and the last builder stay.
- `add-member` takes builders only and starts the new member at once: its
  board tools are registered on the live team and its loop runs.

### Members on other machines (#1889)

A member with `machineId` runs its turns on that machine; the team, its
board and its lead stay on the machine that started the team ("home").

- Home sends each turn with `fleetFetch(machineId, 'POST
  /api/ultrateam/remote/turn', RemoteTurnRequest)`. The machine answers a
  stream of lines (`application/x-ndjson`): `started`, `alive` every 15
  seconds, and one `result` with the turn's outcome. No line for 90 seconds
  ends the turn as a lost connection, which counts as a failed turn. When a
  person stops the member, home sends `DELETE
  /api/ultrateam/remote/turn?teamId=&member=`.
- The machine runs the turn as a child of one chat per team
  (`fleet-team-<hash of home and team>`), created on first use with the
  member's AI, so the turns stay readable there.
- The member's board tools are a relay: on the machine they are a tool set
  whose `tools/list` and `tools/call` go home through `fleetFetch` to `POST
  /api/ultrateam/[teamId]/members/[member]/board` (JSON-RPC, MCP shaped).
  Home answers only the machine the member runs on and runs every call as
  that member.
- Both routes need the link's `chat` scope; `GET /api/ultrateam/models` needs
  `read`; `PATCH /api/ultrateam/[teamId]` needs `operate`. These are rules for
  `FLEET_SCOPE_RULES`.
- These two routes are what the bullets in "Swarms across machines" above
  call `/v1/chat/conversations` and `/api/ultrateam/[teamId]/board`: a
  member's turn needs the team's board tools in the same run, which the plain
  chat API does not carry.

### Swarm summaries

`listFleetSwarms({ machineId?, now? })` in `swarms.ts` answers the Ultrateams
of every workspace on this machine (working and paused ones, and ended ones
from the last 24 hours) and, when a FACTORY fleet server is set up, its
fleets. A FACTORY server that cannot be read is recorded once per 10 minutes
as a fleet `problem` event and leaves the teams in the answer.
`FleetSwarmSummary.workspace` names a team's workspace when it is not the
default one.
