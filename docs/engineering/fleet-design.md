# Fleet: all your FLUJOs, machines and swarms in one place

Status: in development (epic #1894). This page is the design contract for the
Fleet work. Code that differs from it must change this page in the same pull
request.

## What the person gets

It is the page **Machines** (`/fleet`). It shows every machine that belongs to
the person, as a list and as a map:

- **This computer** first, and in the middle of the map.
- **Other computers** the person connected: desktop installs, Docker containers
  and machines rented at Modal, RunPod and Fly.
- **Teams at work** on any of them: teams of a chat (Ultrateam) and FACTORY
  teams, with their progress; their board is one click away.
- **What each one does now**, or why it does not answer. On the map a line lights
  up when something runs along it.

There the person can:

1. **Add a machine**
   - *Another computer*: open Machines on it, press "Add a machine", then
     "Invite another computer", copy the invite link and paste it here under
     "Add a machine" → "Paste an invitation". Both sides show the same four
     words so the person can see they are linking the right pair. An invite
     carries an address the other FLUJO can call. A fresh FLUJO has none yet,
     so its invite says so and offers one button, "In the home network", which
     switches on the home network and makes the
     invite again with the address shown; "Other ways: Tailscale or a tunnel"
     opens those under This computer. Beside the button it says that Windows
     may ask about the firewall. When the home network is on but this computer has no
     address there (a phone hotspot, a guest network), it says so and points
     to Tailscale or a tunnel instead of offering the button again. A link
     with a home-network (`http://`) address says what to check when the
     other FLUJO cannot reach this one: the firewall for private networks.
     A pasted invite without an address says what to do on the other FLUJO
     instead of offering to connect.
   - *A rented machine* ("Rent one in the cloud"): pick Docker, Modal, RunPod or Fly, a size and a power
     mode (always on, or sleep when idle), and which logins, AI models, agents
     and tool servers to copy. RunPod offers CPU sizes only today, so the
     form says that a RunPod machine keeps its data on a network volume
     (RunPod makes one only with at least $5 in the account); once a size
     with a GPU is offered, the form lets it keep its data on its own disk
     instead (see RunPod storage). FLUJO creates the machine, links it and copies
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
   machine's agent, start a team there and check on it. The person starts a
   team in the machine's details too ("Start a team": a goal and its members,
   each with a name, a role and an AI on that machine); the new team opens. A
   meeting is started there the same way ("New meeting" under "What it has" →
   "Meetings"): the panel of a new meeting opens on that
   machine, in its own window. AI models and agents of other machines take
   part in meetings here ("Add somebody" → "On other machines and services").
5. **Control swarms**: pause, resume, add or remove members, change each
   member's AI model and effort, move a member to another machine, hand a
   failed member's work to a fresh agent, read the board and messages, and
   replay the conversation as an animated graph.
6. **Scale machines**: wake, sleep, restart, resize, switch between always on
   and sleep when idle, delete, and update a machine Fleet made to this
   FLUJO's version (it restarts). Cost hints show what each choice costs.
   Each power choice is worded for the machine's provider
   (`sheets/SizeAndPower.tsx`), including what changes while this computer is off:
   a Docker machine runs on this
   computer; a Modal or RunPod machine that sleeps when idle is kept awake by
   this computer while it works, so with this computer off the provider ends
   or stops it a while after its last use, even in the middle of long work;
   Fly sleeps a machine when no requests come in, also mid-work, so long work
   there needs always on; an always-on Modal machine is started again after
   Modal's 24 hours only while this computer is on; always-on RunPod and Fly
   machines cost money all the time.
7. **Copy**: copy models, logins, agents, tool servers and settings to a
   machine, once ("Copy to it") or by itself from then on ("Keep up to date
   there": what is changed here goes over a few seconds later, and never
   replaces what was changed there; see "Keeping a machine in step").
8. **Decide what each machine may do here**: the machine's details name what it
   may do and change it, one switch and one plain sentence per permission
   ("What it may do here"),
   and shows each address of the machine, whether it worked when last tried
   and which one was used last.
9. **See the whole fleet from every machine** (#1945): this FLUJO introduces
   the machines it may change settings on to each other, so each of them
   links directly with the others and shows the whole fleet, not only the
   FLUJO that made or linked it. A machine connected this way says so in its
   details ("Introduced by Main PC"). "Introduce my machines to each other"
   under This computer switches it off. A name given to a machine
   here becomes that machine's own name too (#1946), so every machine shows
   it.
10. **See and take back what another machine's work changed here** (#1926):
    an agent, AI model, app or agent with memory says "Changed by Studio PC,
    10:42" on its own page; "Changed by other machines" under This computer
    lists all such changes, also deleted items and files in project folders. One click shows the difference, one
    more puts it back ("Undo"). Nothing waits for an approval; see "Changes
    by another machine's work".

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
  sealed (`sealing.ts`) with, in this order: the operator secret file
  (`FLUJO_ENCRYPTION_SECRET_FILE`), `FLUJO_FLEET_SEAL_SECRET` (which Fleet
  gives every cloud machine it makes), or the install's system key
  (`utils/encryption/systemKey.ts`: Windows data protection, the macOS
  Keychain or the Linux Secret Service). Values sealed this way start with
  `fleet-seal:v1`.

### Secrets on a computer without a key store (#1936, #1937)

A Linux server or desktop without a Secret Service, WSL, a plain container
and GitHub's Linux runner have none of the three. There Fleet keeps its keys
with basic protection: a random fleet key in `<data>/fleet/seal-key.json`
(private file, with a `.bak` copy), sealed with FLUJO's published
compatibility password (the one in `src/utils/encryption/README.md`). Values
sealed with the fleet key start with `fleet-seal:key-file:v1`. Everything in
Fleet works: the identity, invites, links, cloud accounts, tunnel tokens and
the cloud machines it makes. The same happens when this computer has a key
store that did not answer before this data folder had a system key (a keyring
that is locked at first use).

Basic protection means anyone who copies the data folder can read Fleet's
keys: this FLUJO's identity, the cloud provider keys and the secrets of the
cloud machines it made. A workspace password does not cover them, because
Fleet's keys belong to the install, not to a workspace, and are needed while
no workspace is unlocked.

- **Said plainly, never blocking.** `GET /api/fleet` answers `secrets`
  (`FleetSecretsView`: `protection` is `operator-file`, `environment`,
  `system-key` or `basic`; with `basic`, `keyStore` is `none` or
  `not-answering`). With `basic` the page shows "Fleet’s keys have basic
  protection on this computer" in the person's language: who can read the
  keys, that a workspace password does not cover them, that Fleet works as
  usual, and either how a key store takes them over (`none`) or to unlock the
  keyring (`not-answering`).
- **Moves by itself, once FLUJO notices a stronger protection.** Every 30
  seconds (the fleet runtime) and on every page load, a fleet key with basic
  protection is sealed again with the strongest protection available. The
  fleet key itself stays the same, so nothing else is sealed again. The `.bak`
  copy is replaced first, so once the main file has moved no copy with basic
  protection is left; copies of the fleet key that an interrupted write left
  (`seal-key.json.new.*`, unfinished `*.tmp.*` files older than ten
  minutes) are removed. A move that fails is tried again a minute later. New
  secrets use the stronger protection directly (`fleet-seal:v1`). How soon a
  key store is noticed:
  - a keyring that was locked: within about two minutes of unlocking it (the
    system key waits up to a minute between tries, the move up to a minute);
  - a keyring that appears on a computer that had none: within about five
    and a half minutes, because FLUJO looks for a key store again every five
    minutes (`systemKeyStore.ts`). On Linux this needs
    `DBUS_SESSION_BUS_ADDRESS` in FLUJO's own environment, so a FLUJO started
    outside a desktop session notices a keyring only after a restart;
  - an operator secret file or `FLUJO_FLEET_SEAL_SECRET`: at the next start
    with it, because environment variables are read when FLUJO starts.
- **Never weaker than what is there.** Fleet waits instead of using basic
  protection whenever the protection it depends on does not answer, and says
  so with its own problem code, in the person's language:
  - `KEY_STORE_LOCKED` (503): this data folder set up a system key and the
    store does not hand it over (a locked keyring), also when
    `keys/system-key.json` is damaged, which still means a key existed. The
    advice: unlock the keyring, or unlock FLUJO with the recovery key
    (Settings → Privacy and access → Password and keys).
  - `KEY_SECRET_MISSING` (503): `FLUJO_ENCRYPTION_SECRET_FILE` is set and
    cannot be read, or the fleet key was moved to the operator secret file or
    to `FLUJO_FLEET_SEAL_SECRET` and FLUJO was started without it. The advice:
    start FLUJO again with the same secret. Values sealed straight with that
    protection open again with it.
  Both are `FleetKeysWaitingError`; this machine's identity passes them on
  instead of advising to move `machine.json` away. With the identity already
  open the page opens with the warning and "Try again". With the identity not
  yet open the page cannot show the fleet, so it says "FLUJO couldn’t load
  your fleet." with the same advice and "Try again".
- **Known limit: a copy taken earlier stays readable.** The fleet key is never
  replaced, so a copy of the data folder taken while it had basic protection
  still opens this FLUJO's identity, the cloud provider keys and the cloud
  machines' secrets after the move. To retire that copy, give this FLUJO a new
  fleet identity (move `fleet/machine.json`, `fleet/seal-key.json` and their
  `.bak` files away while FLUJO is stopped, then link the machines again) and
  replace the cloud provider keys at the provider, then link the accounts
  again. The workspace key has the same limit
  (`src/utils/encryption/README.md`).
- **Same choice as comparable tools.** Chromium and Electron's `safeStorage`
  use a hard-coded password (`basic_text`) when Linux has no keyring and tell
  apps to check for it; VS Code offers that weaker store with a warning;
  Tailscale keeps its machine key in a private state file unless a TPM can seal
  it. FLUJO's saved credentials on such a computer use the same published
  password unless the workspace has a password, so Fleet follows it and says
  so.

The tests: `__tests__/fleet/fleetWithoutKeyStore.test.ts` (no store, restart,
a keyring that appears later, a keyring that does not answer, a move that
failed, leftover copies, the unchanged key-store path, a damaged system key
record, keys moved to a secret FLUJO was started without, an unreadable
operator file), `__tests__/fleet/fleetRuntimeKeyProtection.test.ts` (the
30-second check), the "a computer without a key store" cases in
`__tests__/frontend/components/Fleet/MachinesPage.test.tsx`, and the container
smoke check (`scripts/smoke-container-image.mjs`), which also starts the image
without a sealing secret, the way a plain `docker run` or `docker compose`
user does, and needs its page Machines to open with basic protection.

### Machine cards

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
   four-word fingerprint. Invites live 15 minutes and are single use. Every
   unexpired invitation stays open. The answer
   also names the `address` the invite carries (the one asked for, else the
   first address on B's card); it has none when B cannot be reached yet.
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
6. An invite without an address cannot be used (`PEER_UNREACHABLE`, when
   previewing or linking). The advice names the next step: on the machine
   that made the invite, turn on "In the home network" (between two computers at home), Tailscale (on both machines, in the same
   tailnet) or a Cloudflare tunnel, then make a new invite. A desktop has no address until one of these is on.

Cloud machines created by Fleet are paired automatically: the creating FLUJO
puts a one-time invite into the new machine's environment
(`FLUJO_FLEET_JOIN`), waits for the machine to answer on its public address,
and pairs. The invite expires after 30 minutes and is burned on first use, so
seeing it in a provider console later is harmless.

How the join works (#1885, #1894): the creating FLUJO makes the code itself
with the same `newInviteCode()` as every invite (128 random bits, 26
lower-case base32 characters) and gives the new machine
`FLUJO_FLEET_JOIN=<code>` and `FLUJO_FLEET_JOIN_EXPIRES_AT=<ISO time>`.
On start, a FLUJO with `FLUJO_FLEET_JOIN` set (a bare code or a whole invite
link) holds that code as one open, single-use invite for its own `machineId`
until it expires (#1883); `registerJoinInvite` answers `registered`, `known`,
`expired` or `none`. `FLUJO_FLEET_JOIN_EXPIRES_AT` can shorten the time but
never make it longer than 30 minutes from the machine's first start. The
creating FLUJO waits for `GET <address>/api/fleet/protocol/card` and takes
only a `SignedFleetMachineCard` whose signature its own key made
(`isValidCard`), builds the link with `buildFleetInviteLink({address,
machineId: card.machineId, code})` and calls
`linkWithInvite({invite, name, managed})`. The code never leaves the
creating FLUJO except into the new machine's environment.

Invite links are written and read in one place, `buildFleetInviteLink` and
`parseFleetInviteLink` in `src/shared/types/fleet.ts`, so the page Machines, the
server and machine creation agree on the format; the server then checks the
machine id, the code (26 lower-case base32 characters) and the address and
answers `INVITE_INVALID` otherwise. `POST /api/fleet/links/preview {invite}`
reads the inviting machine's signed card before linking and answers
`FleetLinkPreview` (machine id, address, four-word fingerprint, name, kind,
FLUJO version), so the person can compare the words first.

After a wake, restart or resize, Fleet waits for the card again and accepts
it only when it is signed by the machine's own key and names the same
`machineId`; a machine that answers as another machine is refused. A new
address changes only `managed.url` (and the link's address when it was the
old managed one); the stored signed card is never edited, and `updateLink`
refuses a change of a link's machine id or public key.

### Scopes

A link grants scopes in each direction separately (`FleetScope`):

| Scope | Allows the other machine to |
|---|---|
| `read` | see this machine's card, state, resources (names only) and swarms |
| `chat` | start, read and continue chats and agent runs (`/v1/chat/**`), and see and answer what needs the person here (`/api/needs-you/**`) |
| `models` | call models and agents through `/v1/models`, `/v1/chat/completions`, `/v1/responses` (and `/v1/responses/{id}/cancel`), `/v1/messages` |
| `tools` | use tool servers through `/mcp-proxy/**` and `/mcp-flows` |
| `manage` | create, change and delete models, tool servers, agents, personas, meetings and settings |
| `operate` | pause, resume, scale and retask swarms; sleep, wake and restart this machine |
| `logins` | receive copies of logins and keys, and send fresh logins back |
| `impersonate` | open this FLUJO's whole UI |

Own devices of the same person get every scope by default; the person can
narrow them per link. A request outside the granted scopes answers 403
`SCOPE_DENIED` naming the missing scope. The path-to-scope table is
`FLEET_SCOPE_RULES` in `src/backend/services/fleet/scopes.ts`; a path that no
rule names needs `impersonate`. The first rule that matches decides; `*`
stands for one path segment and a trailing `/**` for everything below.
Every path Fleet itself reaches on another machine has its rule (#1894,
`__tests__/fleet/fleetScopes.test.ts` lists them): a member's turn
(`/api/ultrateam/remote/**`) and its board relay
(`POST /api/ultrateam/*/members/*/board`) need `chat`;
`GET /api/fleet/local/describe`, `GET /api/fleet/offers` and reading
`/api/ultrateam/**` need `read`; changing a team (`/api/ultrateam/**`) and
`POST /api/fleet/swarms/*/action` need `operate`; a fresh Codex login
(`POST /api/fleet/logins/codex`) needs `logins`; `POST /api/fleet/receive`,
`POST /api/fleet/remove`,
`POST /api/fleet/introductions/*` and `PATCH /api/fleet/this` (a machine's
name) need `manage` (#1945, #1946).

A scope never lends this machine's own links to the caller (#1894). Work a
linked machine starts here runs marked as that machine's
(`runForLinkedMachine` in `src/backend/services/fleet/fleetCaller.ts`):

- any request with its fleet pass. A link with `impersonate` already has the
  whole interface, so nothing is refused to it; its AI work (requests that
  need `chat`, `models`, `tools` or `operate`) still carries the machine's id
  with `+person` behind it, which only notes where changes and messages come
  from. The person's own clicks in the opened machine carry no mark;
- every member turn of a team it started (`startedByMachine`) and every chat
  turn a message of that team starts, whoever brought the message; a team
  the person started stays the person's own even when a linked machine's
  call set its loop going;
- a Persona dispatch it submitted (`linkedMachine` on the dispatch record);
  the dispatcher's pump itself and every other dispatch run unmarked.

In such work, unless its mark ends in `+person`, the fleet tools of the built-in FLUJO tool server (`fleet_ask`,
`fleet_start_team`, `fleet_team`, `fleet_copy`, `fleet_remove`, `fleet_power`, `fleet_machines`) answer
403 with a plain refusal instead of running (`answerWithoutServer` in
`src/backend/services/mcp/callWithoutServer.ts`), so text a linked machine
sends an agent here cannot make it act on this machine's other machines.
The planned-run tools (`create_planned_execution`,
`update_planned_execution`, `run_planned_execution`) are refused too,
because a planned run starts later as this machine's own work. The mark
also crosses the built-in tool server's own calls back into FLUJO
(`call_mcp_tool`, `execute_flow` and the rest): the call carries
`_meta.flujo.fleetCaller`, the tool server sends it back as the
`x-flujo-fleet-caller` header, and the route wrapper marks that request
again. A fleet pass always wins over the header, so a caller cannot name
another machine there. The owner routes of Fleet answer marked work 403
`SCOPE_DENIED` ("only the person on this machine can use its Fleet").
`/mcp-proxy/flujo` and `GET /api/fleet/offers` leave the built-in FLUJO tool
server out for a caller without `impersonate`.

### Changes by another machine's work (#1926)

An AI that another machine set to work here may change this FLUJO's agents,
AI models, apps, agents with memory and project files, as it always could.
A machine that keeps this one in step (#1892) changes agents, AI models, apps
and settings too. FLUJO notes each change (`machineChanges.ts`), so the person
sees who made it and can take it back:

- The note keeps the item as it was before the first change the person has
  not looked at yet, and every machine that changed it since. Each view carries
  its revision. If it changes again before "Keep it" or "Undo", no action is
  taken and the difference updates first. Otherwise the note ends when the
  person changes the item, chooses an action, or when the item is back to how
  it was. Running a changed item later is the person's own work;
  nothing is refused or held back.
- Notes lie beside the items (`db/machine-changes/` of the workspace), so
  copies, exports and packages never carry them. Keys inside a note stay as
  they are stored, and the difference shows them masked.
- The activity list gets one line when a machine first changes an item, not
  one per save. An agent's version history says which machine saved a version.
- Saving a machine change tells open pages to read these marks and the Fleet
  overview again, so a new change appears without returning to the page. If
  FLUJO cannot check a shown change again, the old mark and list stay visible
  but say they may be out of date. FLUJO keeps trying by itself until it can
  show the current changes.
- "Undo" on an item that work added moves it to the trash, also where it is
  used; on a deleted one it brings it back with its key.
- A copy to an agent with memory also notes the apps it could use and every
  memory it changed (`PersonaParts`). "Undo" gives these back and forgets the
  memories the copy brought. A memory that was corrected or forgotten since
  stays that way.
- Files are noted for each app call that changes them, in any folder, like
  those of a chat ([files can always come back](../architecture/earlier-files.md)).
  One note stands for one project: the folder with its git history, or else
  the folder the call worked in. Between two calls nothing is compared, so
  what the person does there stays theirs. While a program that work started
  goes on (an app says so with `_meta.flujo.running` in its answer), FLUJO
  waits for it (`wait` of the terminal app without a session), looks once more
  when it has ended, and says until then that the work still goes on. What
  changes after the run is over may also be the person's: it is shown, and
  "Undo" leaves it as it is.
- "Undo" puts each noted file back to how it was before that work first
  touched it. A file the person changed since stays, and the earlier one is
  put next to it. The window says beforehand which files these are.
- Earlier states share the room of all earlier states of files. When the
  oldest had to go, the change can be seen but no longer undone, and says so.
- A run that waited for the person's answer goes on as the work of the
  machine that set it going (`continueLinkedWork`).
- A message joins an agent with memory's running work only when both come
  from the same machine. Otherwise it waits and becomes the next piece of
  work, so neither sender's text steers the other's work.

`machineChangeActions.ts` compares and undoes. The routes are the owner's:

| Route | Body | Answer |
|---|---|---|
| `GET /api/fleet/changes` | | `{ changes: MachineChangeView[] }`, newest first |
| `GET /api/fleet/changes/[changeId]` | | `MachineChangeDetail`: the values that differ, or the file difference, and `canUndo` |
| `POST /api/fleet/changes/[changeId]` | `{ action: 'undo' \| 'keep', revision }` | `{ filesLeft, changed? }` |

### Introductions (#1945)

Without introductions every machine shows only the FLUJOs it was linked with
by hand: a cloud machine made on the desktop knows the desktop and nothing
else. A FLUJO that holds `manage` on two linked machines therefore introduces
them to each other, so they hold an ordinary direct link of their own:

1. The introducing FLUJO (I) asks machine X for an invite meant for machine Y:
   `POST /api/fleet/introductions/invite {forMachineId: Y, addresses}`, a peer
   route that needs `manage` (it goes through `/api/fleet/protocol/rpc` like
   every peer call). X makes a normal one-time invite (`createInvite`, 3
   minutes) and notes in `introductions.json` that its code is meant for Y
   alone, who introduced it, and the addresses I knows for Y. Those become
   learned addresses of X's new link (checked as Y before use), so X can call
   Y even when Y's own card names no address.
2. I gives the invite to Y: `POST /api/fleet/introductions/accept {invite,
   addresses}`, also `manage`. Y links with X exactly as if the person had
   pasted the invite (`linkWithInvite`), trying the invite's address first and
   then the other addresses I knows for X.
3. X's pairing (`acceptPairRequest`) checks the invite as always and, for an
   introduction invite, that the machine using it is Y (`INVITE_INVALID`
   otherwise; the code is burned either way).

The result is a normal signed link: X and Y call each other directly and
nothing passes through I afterwards. Introductions add no way around
signatures or scopes, and a call still never passes through a machine to
reach that machine's other machines.

- **Rights**: an introduced link allows at most `FLEET_INTRODUCED_SCOPES`
  each way (`read`, `chat`, `models`, `tools`, `operate`), never `manage`,
  `logins` or `impersonate`, and never more than I itself may do on that
  machine (I's rights there, cut down to that list; `impersonate` counts as
  all of them). On each machine the person changes or removes it like any
  other link ("What it may do here", "Disconnect").
- **Marked**: the link keeps `introducedBy {machineId, name, at}`; the page
  shows "Introduced by <name>" in the machine's details, under "About this
  machine" (`FleetMachineView.introducedBy`, the introducer named as this FLUJO
  names it). "What happened" says "Connected with Y, introduced by I"
  on X and Y, and I records `machine.introduced`.
- **When**: right after a link is made (`machine.linked`), every 2 minutes,
  and a moment after the page Machines reads `GET /api/fleet`, so machines linked
  before this version (two Fly machines made earlier) are introduced after an
  update without anyone doing anything. Only machines I heard from in the last
  10 minutes are asked (an open page Machines asks every machine at least every
  5 minutes), and never one that sleeps, so the sweep wakes nothing and adds
  no failed calls to the activity. A machine that is away is introduced once
  it is back. One sweep runs at a time and nothing waits for it.
- **Which way**: the machine with a public address makes the invite, since the
  other one has to call it; when that fails the other way is tried. Both need
  an encrypted route from I (https, Tailscale or this computer), because an
  invite is a secret. Two machines without any address the other can call
  stay as they are.
- **What it does not do again**: a pair once introduced, or found already
  linked, is not asked again. Two machines whose link the person removed on
  one of them (a link made by hand, or an introduced one: removing it by hand
  drops its mark) are never linked again by any FLUJO's introduction, however
  long ago that was: each machine notes such a removal for good in
  `introductions.json` (`removed`), not only in the removed link, which is
  kept 30 days. The note goes away only when the person links the two by hand
  again. Nor is a machine linked whose own introductions are switched off.
  A machine that cannot take an introduction now (an older FLUJO without the
  routes, a link without `manage`) is asked again after 6 hours, or at once
  when its version, the rights or its addresses change. Other failures are
  tried again after 1, 5, 15, 30 and then every 60 minutes.
- **Room for the person's invites**: a machine keeps at most 2 introduction
  invites open at a time (they close within 3 minutes) and answers `busy`
  beyond that. Introduction invites are marked in the invite store and do not
  count toward the 10 open invites the person may have, so they never push
  out an invite the person made.
- **Forgetting**: when the person removes a machine in Fleet on I (unlinks or
  deletes it), I tells every machine it may change settings on, and every
  machine it ever tried to introduce it to:
  `POST /api/fleet/introductions/forget {machineId, gone}` (`manage`). Each
  removes its link to that machine only when I introduced it; a link the
  person made by hand, or one another FLUJO introduced, stays. Asking all of
  them, not only the pairs I saved as introduced, also reaches a pair I linked
  without hearing back (the answer came after I stopped waiting, or I
  restarted in between). A deleted machine is not called (`gone`). A machine
  that is away hears it once it is back (the list waits in
  `introductions.json`), so no machine is left with a link to a machine that
  no longer exists. When two FLUJOs introduce the same two machines at the
  same moment, both machines keep the introducer with the lower machine id,
  so its "forget" works on both.
- **Off switch**: "Introduce my machines to each other" under This computer
  (`GET`/`PATCH /api/fleet/introductions {enabled}`, on by default). Off,
  this FLUJO neither introduces its machines nor takes introductions
  (`declined`, reason `off`).
- **Names** (#1946): a machine Fleet makes starts with the name the person
  gave it (`FLUJO_FLEET_NAME` in its environment; `identity.ts` keeps it in
  `machine.json`, so it stays after an update). A machine Fleet made, or one
  the person named when linking it or renamed in Fleet here, gets the name as
  its own through
  `PATCH /api/fleet/this {name}` (`manage`; a name is no secret, so it may
  travel over the home network), once per name: a name the person later
  gives it on the machine itself stays. The machine's activity says who named
  it (`machine.named`, with the new name in `named`, so the line reads the
  same in every language), its own page Machines shows the name at once, and it
  tells every linked
  machine its new signed card (the address notice of "When addresses change"
  now includes the name), so the name shows everywhere. Machines made before
  this version get their name the same way after an update.

- **What an introduction cannot check**: the machine that makes the invite
  cannot see whether the machine it is meant for belongs to the person's
  fleet, and the machine that joins cannot see whether I also holds `manage`
  on the inviting machine. So a FLUJO that holds `manage` on a machine can
  have it link with any machine of its choosing, with at most the introduced
  rights above and never more than that FLUJO itself may do there. This adds
  little to what `manage` already allows (it covers changing tool servers,
  `/api/mcp/servers/**`), and such a link is always shown as "introduced by"
  that FLUJO, where the person can remove it.

| Peer route (scope `manage`) | Body | Answer |
|---|---|---|
| `POST /api/fleet/introductions/invite` | `FleetIntroductionInviteRequest {forMachineId, addresses?}` | `FleetIntroductionAnswer`: `invite` with the invite link, `already` (linked), `declined` with `reason` (`off`, `removed`, `busy`) |
| `POST /api/fleet/introductions/accept` | `FleetIntroductionAcceptRequest {invite, addresses?}` | `FleetIntroductionAnswer`: `linked`, `already`, `declined`, or `unreachable` with the `problem` |
| `POST /api/fleet/introductions/forget` | `FleetIntroductionForgetRequest {machineId, gone?}` | `FleetIntroductionForgetResult {forgotten}` |
| `PATCH /api/fleet/this` | `{name}` | `FleetThisMachine` |

The whole of it is checked with three throwaway FLUJOs by
`scripts/fleet-mesh-real.mjs` (`--mode start` after
`node scripts/run-next-build.mjs`): A links B and C with every right; then B
lists C and C lists B, marked as introduced by A; B asks C's stand-in AI
through `POST /api/fleet/machines/[machineId]/ask`; names given on A reach B
and C, and so does a rename; unlinking C on A removes C from B.

### Signed requests

Every peer request carries:

- `X-Flujo-Fleet-From`: caller `machineId`
- `X-Flujo-Fleet-To`: target `machineId`
- `X-Flujo-Fleet-Time`: ISO time (allowed skew ±5 minutes; outside it the
  answer is `CLOCK_SKEW` with both times)
- `X-Flujo-Fleet-Nonce`: 16 random bytes, base64url (kept 10 minutes to refuse
  replays). The nonces live in memory, so each FLUJO also keeps, per linked
  machine, the newest signed time it accepted from it, in that machine's own
  clock (`<data>/fleet/replay-floors.json`, `replayFloors.ts`). A request runs
  only once that floor on disk covers it; the floor saved runs a second
  ahead, so a busy link writes about once a second. After a restart, a
  request signed at or before the floor of its sender is refused
  (`REPLAYED`): one recorded before a restart cannot run again, however far
  the two clocks differ. A request signed while the target was not running
  (a cloud machine its first request wakes) is not refused. When the floor
  cannot be saved, the request still runs and the activity list says why.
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
  page assets work). Which of the peer's addresses a call uses is decided by
  `routes.ts` (`sendDirect`): only addresses checked to answer as that
  machine, fastest first (see "Routes between machines" below).
- **How long a call waits**: the caller's own `timeoutMs` bounds only the
  wait for the answer to start; after that the answer may take as long as it
  needs and pause as long as it needs. Fleet calls, and the call a machine
  makes to itself to answer one, go through `patientFetch.ts` (undici with no
  header or body time limit), because plain `fetch` cuts every answer that has
  not started, or that pauses, after 5 minutes. The call a machine makes to
  itself stops when its answer has not started within the caller's
  `timeoutMs` and a minute more: the caller has given up by then, and nothing
  stays held until a restart. A question to another machine and a change to a
  team there have no limit of their own: the caller waits as long as the other
  machine says it is at work (next point) and gives up when it hears nothing
  for two minutes.
- **Answers start at once** (`earlyAnswer.ts`): RunPod's proxy, Cloudflare
  tunnels and other gateways give up on an answer that has not started within
  about 100 seconds. Every rpc carries `x-flujo-fleet-early: 1`; the other
  machine (or relay) answers `200` at once with `x-flujo-fleet-framed: 1`,
  a newline then and every 15 seconds while the call runs, then one line of
  JSON with the real status and headers (or the fleet problem, with
  `undelivered` when a relay could not pass the call on), then the real
  body. An older FLUJO answers the plain way, which still works.
- **Answers that do not come from FLUJO** (no `x-flujo-fleet-rpc` mark, from a
  proxy or gateway in front of the machine): a `504` or `524` means
  something on the way gave up waiting, so the call fails with
  `PEER_TIMEOUT` (the other machine may still be working on it). A read goes
  on to the next route; a change goes on only when the answer proves it never
  arrived (`404` or `421`: no fleet route at that address, or
  `x-flujo-fleet-undelivered`), else it fails with `PEER_UNREACHABLE` saying
  it was not sent again.
- **Reverse inbox**: a machine that cannot be reached (a desktop behind NAT)
  keeps `GET https://<peer>/api/fleet/protocol/inbox` open (SSE, signed,
  re-opened every 50 s because RunPod's proxy cuts requests at 100 s). The
  peer queues `FleetRpcRequest`s there; the desktop runs them locally and
  posts `FleetRpcReplyChunk`s to `POST /api/fleet/protocol/reply`. A call to
  a machine with no open inbox fails at once with `PEER_UNREACHABLE` and the
  time it was last seen; it is never queued for later (no replayed changes
  after a reconnect). An open line does not prove that a call is still worked
  on (FLUJO may have restarted there), so the machine that keeps the line
  posts every 15 seconds which calls it is working on (`working` in the same
  POST, announced by `working=1` in the signed inbox path). A call it no
  longer names fails after two minutes. A line can break without a word, and
  what was written into it is lost: when the same FLUJO opens its next line, a
  call it never named or answered is written into that one again, unchanged, so
  its signature lets it run only once. When FLUJO was started again there, its
  first line says so (`run=` in the same path) and the calls it does not know
  fail at once; one nobody waits for any more is
  stopped there. An older FLUJO names none and gets 61 minutes to start its
  answer, as on a direct call.
- **Encrypted open lines**: the keeper says in the signed inbox path whether
  it reached the other machine over an encrypted route
  (`/api/fleet/protocol/inbox?encrypted=1&working=1&run=…` for https and this computer
  itself; nobody can add it without the keeper's key). Calls that can carry
  keys or logins (`carriesSecrets`) only go down such a line; a line kept
  over plain http on the home network (one of the two FLUJOs is older, see
  "Encrypted on the home network") carries everything else. The keeper
  tries encrypted addresses first.
- **Relay** (two desktops behind NAT): both keep an inbox open on a shared
  always-on machine; requests carry `relayTo` and stay signed end to end by
  the original caller. The relay passes the call on down the open line the
  target keeps there, else straight to an address of the target it checked a
  moment ago (`passOn`; it checks nothing while the caller waits). A machine
  that keeps an open line on the caller can be the relay too: the call goes
  down that line with `relayTo`, and that machine
  passes it on the same way. This is how a cloud machine that sleeps when
  idle reaches a home desktop that has not used it lately: through the
  laptop that does. The caller puts its wait in the request
  (`FleetRpcRequest.timeoutMs`); the relay waits as long for the answer to
  start (5 minutes for a caller that does not say). A caller may try every
  relay it knows, one after the other. A relay that cannot pass a call on (no open line and no address that
  answers, or only plain ones for keys and logins) answers with the
  `x-flujo-fleet-undelivered` mark (or `undelivered` on the answer down an
  open line), so the caller may try the next relay even with a change. A
  change whose connection to a relay broke after it was sent is never sent
  through another relay or route: it fails with `PEER_UNREACHABLE` saying it
  was not sent again.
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
the server answers 401. The ticket is answered with a small page that sets
the cookie and moves on by itself, not with a redirect: the window was opened
from this FLUJO, another site, and a browser keeps a `SameSite=Strict` cookie
off every hop of that navigation. The server closes after 30 idle minutes.
`FleetOpenRequest {path?}` chooses the first page (`/chat?conversation=<id>`,
say); the path must stay on that FLUJO (`normalizeFleetPath`), and the ticket
is put on it in place of any ticket the path already carried.

### Cloud machines

Provider adapters live in `src/backend/services/fleet/providers/` and share
one interface (`FleetProviderAdapter`): `check(account)`, `create(spec)`,
`status(ref)`, `wake(ref)`, `sleep(ref)`, `restart(ref)`, `resize(ref, size)`,
`remove(ref)`, `logs(ref)`, `costHint(spec)`; also `sizes()`, `bootTimeoutMs`,
`find(machineKey)` and `cleanup(machineKey)` for resuming after a restart, and
the optional `keepAlive(ref, until)` (RunPod's `stopAt`, a connection through
Modal's tunnel), `setPower(ref)` (applies a new power mode on the provider's
side) and `update(ref, runtime)` (starts the machine again on another image,
keeping its data).

| Provider | Machine | Address | Sleep when idle | Data |
|---|---|---|---|---|
| Docker | container from the official image, memory = memory + swap, `unless-stopped` when always on | `http://127.0.0.1:<port>` | `docker stop` / `start` | named volume `flujo-fleet-<key>` at the image's own `/app/data` (a new volume takes that folder's owner, so FLUJO's `node` user can write) |
| Modal | Sandbox from the official image, `encryptedPorts` 4200, app `flujo-fleet` | Modal tunnel URL (new on every start; the link's addresses follow through `updateLink`) | terminate (Modal commits the volume when a sandbox ends); wake = new sandbox on the same volume; Modal's own idle timeout (`idleMinutes` + 15) ends an unused sandbox; running sandboxes still wanted are renewed before Modal's 24 h limit, and an always-on machine Modal ended without a sleep action is started again | Modal Volume `flujo-fleet-<key>` (version 2, since version 1 refuses hard links) at `/data`; FLUJO keeps its data in `/data/flujo`, since Modal mounts a volume as a link and FLUJO refuses a linked data folder |
| RunPod | CPU (or GPU) pod from the official image, port `4200/http`, REST API v2 (`api.runpod.io/v2`) | `https://<pod>-4200.proxy.runpod.net` | stop / start (the data storage is still billed; shown); RunPod's own `stopAt`, pushed forward while used | at `/workspace` (`FLUJO_DATA_DIR=/workspace/flujo`): the pod's own 10 GB volume disk for GPU pods, a 10 GB network volume for CPU pods or when chosen (see "RunPod storage") |
| Fly | Machine with an https service and `autostop = suspend` (≤ 2 GB) or `stop` | `https://<app>.fly.dev` | Fly's own autostop; autostart on request | Fly volume at `/data`; the machine starts as root, hands `/data` to `node`, then runs FLUJO as `node` |

- The image is always the official `ghcr.io/mario-andreschak/flujo:<this
  FLUJO's version>`, pinned by digest when the registry gives one
  (`providers/image.ts` `officialImage()`), or `FLUJO_FLEET_IMAGE` when it is
  set (an image built from this FLUJO). When the registry answers that this
  version has no image, making or updating a machine is refused at once with
  `IMAGE_NOT_PUBLISHED` and what to do (a released version, or
  `FLUJO_FLEET_IMAGE`), before the provider is asked for anything. A registry
  that cannot be reached does not stop it: the tag is used and the machine's
  own start decides.
- Docker downloads the image only when this computer does not have it yet, so
  an image built here (`docker build -t <name> .` and
  `FLUJO_FLEET_IMAGE=<name>`) is used as it is.
- A machine that answers without Fleet (`VERSION_MISMATCH`) is told apart by
  the version in its image's tag: older than this FLUJO (use "Update to <version>" on the
  machine, or fix `FLUJO_FLEET_IMAGE` for a new one), the same version (this
  FLUJO is a development build newer than the published image: use the next
  release or `FLUJO_FLEET_IMAGE`), or newer (update FLUJO here).
- The machine idles to sleep after `idleMinutes` without fleet calls, chats
  or running swarms (sleep-when-idle mode). The desktop wakes it on demand
  before a call and shows "waking up" meanwhile.
- Every provider call has a bounded timeout and is retried on transient
  errors; a refusal keeps the provider's own words in `FleetProblem.detail`.
- Cost hints come from the adapter (`costHint`), never from guesses in the UI.

#### RunPod storage (#1885)

`FleetCreateMachineRequest.storage` (`FleetMachineStorage`) says where a
RunPod machine keeps FLUJO's data while it sleeps. Left out, RunPod machines
with a GPU keep it on their own disk and machines without one on a network
volume (`runpodStorage(size, chosen)`); the ref remembers the choice in
`resources.storage`.

| | `machine-disk` (the pod's own volume disk, `mounts.persistent`) | `network-volume` (`mounts.network`) |
|---|---|---|
| Who can have it | GPU pods only: RunPod refuses a volume disk on CPU pods, so asking for one there answers `INVALID_REQUEST` with the next step | every pod |
| Making it | made with the pod: no second call, no data center to wait for, no minimum balance | made after the pod found its data center; RunPod makes one only with at least $5 in the account |
| Waking | the pod starts again on the same computer, because its data lives there. When that computer has no free GPU, waking answers `PROVIDER_NO_CAPACITY` with RunPod's words and the next steps: try again in a while, or make a new machine, copy the things over from Fleet and delete this one, or use a network volume next time | any computer of the data center can start the pod |
| Changing size | refused (`INVALID_REQUEST`): make a new machine and copy | a new pod is made on the same volume |
| Asleep, 10 GB (December 2026 prices) | $2.00 a month: RunPod bills a stopped pod's disk at $0.20 per GB, twice the running price | $0.90 a month ($0.09 per GB), running or not |

A real RunPod check, `__tests__/fleet/machines/runpodLive.test.ts`, runs only
with `FLUJO_RUNPOD_LIVE_KEY_FILE` set: it makes a GPU machine on its own
disk, waits for FLUJO to answer at its address, writes a file to the disk,
puts the machine to sleep, wakes it, finds the file again and removes
everything, stopping before it spends `FLUJO_RUNPOD_LIVE_MAX_USD` (default
$0.10). The key is read from the file and never printed.

#### Making, changing and sleeping cloud machines (#1885)

- `POST /api/fleet/machines` (`FleetCreateMachineRequest`) answers
  `202 {creationId}` at once. Progress arrives as `machine.step` fleet events
  with `creationId` and `step` (`prepare`, `create`, `boot`, `link`, `copy`,
  `done`); a failure carries `problem`. `GET /api/fleet/machines` gives
  `FleetMachinesInfo`: creations of the last 7 days and each provider's
  small, medium and large sizes with costs. A failed creation stays on the
  page for 30 minutes; its details' "Remove from the list" button
  (`DELETE /api/fleet/machines {creationId}`) takes it off for good, here and
  on every page that reads the list. A creation still being made is refused
  (`MACHINE_BUSY`); one whose removal at the provider is still being retried
  keeps being retried out of sight.
- A new machine that never accepts the join code it was started with (it
  still answers `INVITE_INVALID` after the 3-minute link retry) fails as
  `MACHINE_BOOT_FAILED` with "Make the machine again", not with the
  pasted-invite advice to copy the link again.
- Every provider call is written to `<data>/fleet/machines-journal.json`
  before it is made and marked done after. A call whose outcome is unknown is
  never sent again. After a restart, a creation whose machine was finished and
  whose join code is still valid continues once the provider confirms the
  machine exists (`find`); anything else is removed (`cleanup`) and the
  creation ends as `cleaned-up` with the reason. A creation that cannot be
  checked yet (the provider or the account cannot be reached) is checked again
  on every power sweep until it can, and its problem is shown once. A creation
  that fails removes what it made. When the removal cannot reach the provider
  for now (`PROVIDER_UNAVAILABLE`, `DOCKER_NOT_RUNNING`, a timeout, a rate
  limit, or its account is not connected here at the moment), the creation stays `cleaning-up` and every power sweep tries the
  removal again until it is done, during this run and after a restart; its
  problem says so, names the parts left and is shown once per new reason. When
  the provider refuses the removal for good (a revoked key, a refusal), the
  creation ends as `failed` and the problem names the parts left. One that
  fails before anything was asked of the provider ends as `cleaned-up`
  without a cleanup call.
- Each cloud machine gets its own sealing secret (`FLUJO_FLEET_SEAL_SECRET`,
  kept in the provider's secret store: a Modal Secret, a RunPod secret, a Fly
  app secret). The creating FLUJO keeps it sealed in the journal, because a
  Modal wake or a RunPod resize starts a new sandbox or pod on the same data.
- `POST /api/fleet/machines/[machineId]/actions` (`FleetMachineAction`)
  answers `FleetMachineActionResult`. Resizing a RunPod machine makes a new
  pod on the same volume; waking a Modal machine makes a new sandbox. Both
  move the link's address. Every action reads the link again once it holds
  the machine's lock, so an action that waited behind a wake acts on the
  machine the wake made. However an action ends, nothing stays pending in the
  journal: a failed action can be tried again at once, and the machine's
  state is read again from the provider. FLUJO works on an action for at most
  the provider's start time plus 10 minutes, and an update 20 minutes more
  for downloading the new image (`fleetActionLimitMs`, shared); the page
  waits a minute longer than that, so a slow update is not shown as timed out
  while it still runs. Meanwhile, `told` of the machine in `GET /api/fleet`
  names what the person asked for, and why it did not work after it failed, so every page
  shows the same, also after a reload. Another action or
  `DELETE /api/fleet/machines/[machineId]/actions` (closing the message)
  takes that away.
- `update` (the "Update to <version>" button on a machine Fleet made that runs an older FLUJO) starts the machine
  again on the image of this FLUJO's version
  (`officialImage()`, or `FLUJO_FLEET_IMAGE`) and keeps its data; chats that
  are working there [go on by themselves](../architecture/goes-on-by-itself.md)
  afterwards, which the page says beside the button and, with their
  number, under "Choose several". Only the chats of a FLUJO that is older than
  going on by itself stop once. The link
  stores the image it now runs (`managed.image`). It is refused with
  `IMAGE_NOT_PUBLISHED` when that image does not exist, before the machine is
  touched. Docker makes a new container from the new image on the same volume
  and port (the old one is set aside and put back, named and running as
  before, when setting it aside or making the new one fails; an update after
  one that stopped half way finishes it and never removes the machine's own
  container); Modal starts a new sandbox on the same volume; RunPod sets the pod's
  image and starts it again; Fly replaces the image in the machine's
  configuration. An adapter without `update` answers `INVALID_REQUEST` with
  the way out (a new machine and copying).
- The event lines of cloud machines name a machine by the name given on this
  FLUJO (`localName`), otherwise by its own.
- Optional copying after linking loads `copy.ts` lazily
  (`await import('./copy')`) and calls
  `copyToMachine(machineId, FleetCopyRequest): Promise<FleetCopyResult>`
  (#1887). Items that fail give `COPY_PARTIAL`; the machine is still ready.
- Sleep when idle (`power.ts`, started at server start and by every fleet
  route): every minute, a sleep-when-idle machine without fleet calls for
  `idleMinutes` is asked `GET /api/fleet/local/describe` through
  `fleetJson`. The answer is read as `FleetLocalBusyState` with
  `isFleetMachineBusy` (shared, `src/shared/types/fleet.ts`): a `busy`
  boolean wins; otherwise running chats in `counts` or `resources`, or a
  working, running or starting team, mean busy (a FACTORY fleet is listed but
  runs elsewhere, so it does not keep the machine awake). The machine sleeps
  only when it is not busy, or when it has not answered for three sweeps while
  its provider reports it running. When those sweeps ran out of time, its
  signed machine card is asked too: a machine that answers there stays awake,
  and the person is told once that it is too slow to say whether it works.
- `GET /api/fleet/local/describe` answers `FleetLocalDescription`: the signed
  card, `counts`, `swarms` (`listFleetSwarms({ machineId: thisMachineId() })`,
  teams and FACTORY fleets) and `busy`, which is true while any conversation
  of any workspace is running or a team works. That is taken from the chats in
  memory and the team records alone, never from an older value; while the
  records are not known it is true. Callers in one workspace join
  the same running read even after 15 seconds; a completed answer is kept for
  15 seconds from when the read ends. `?refresh=1` reads it again now: the
  list a person opens in a machine's details asks for that, so it shows what is
  there at that moment.
- Each description part has one running read per workspace. After six seconds
  the description answers with that part's last completed value and names it in
  `stillReading`. While that is the chats or the teams, the page says "Asking how
  it is…" instead of "Ready"; a list of things that is still being counted
  does not change how the machine is. The read keeps going in the
  background and its result is reused; one that has not ended after a minute is
  replaced by a fresh one. Parts that take more than three seconds are named
  with their duration in the log.
- A linked machine whose background description gets `PEER_TIMEOUT` while its
  signed card still answers keeps its last complete description and stays
  online (a cloud machine keeps the state its provider names). The card is asked
  at its addresses, and else down its open line or through a machine that passes
  calls on. The list, the map and the details say "Answers slowly", and the details
  adds when it was seen, instead of showing a red problem. When the
  card does not answer either, it is offline as before.
- Use wakes, looking does not: `fleetFetch` wakes a sleeping machine
  (`ensureAwake`) and counts as use (`noteActivity`) unless the call is made
  with `background: true`. The sleep sweep's own question and the directory
  of offers are background calls, and a sweep that sees real use start while
  it asked leaves the machine awake.
- `ensureAwake` wakes only a machine its provider reports as not running. A
  machine that answered within the last minute (the link's `lastSeenAt`) is
  not asked about again, as long as no action is running on it and its last
  known state is running or unknown. While a restart, update, resize or sleep
  runs, a call waits for it and the machine is checked after it; a machine an
  action left starting or waking is asked about first. When the provider
  cannot be asked (its API is down, rate-limited, or the key was revoked), the
  call goes ahead unless the machine is known to be asleep, because a running
  machine still answers; the provider is asked again after a minute and the
  problem is shown once.
- Modal sandboxes end after 24 hours. From 21 hours on, a running Modal
  machine that is still wanted (always on, or sleep when idle and used) is
  started again on the same volume at the first sweep where it says it is not
  working; from 23 hours on, even while it works. A machine that does not
  answer whether it works counts as working until then, so a busy machine is
  not cut short. The renewal itself (`renewMachine`) runs under the machine's
  lock and checks again that the same sandbox still runs, so a sleep,
  restart or update pressed meanwhile wins. A machine that is asleep, waking
  or broken is never started by the renewal.
- A sleep action (the page, the agent tool, or the idle sweep) is remembered
  in the journal (`sleptAt`) until a wake, restart, update or a resize that
  leaves the machine running clears it. An always-on Modal machine that is
  not running without that mark was ended by Modal (its 24-hour limit while
  this computer was off, a renewal that failed half way, or the idle limit a
  sandbox keeps from before it was switched to always on); the sweep checks
  always-on Modal machines at least every five minutes and starts such a
  machine again (`restoreMachine`, under the machine's lock). One the person
  put to sleep stays asleep until it is woken.
- A Modal machine that sleeps when idle gets Modal's own idle timeout of
  `idleMinutes` plus 15 minutes, so this FLUJO decides first: it asks the
  machine whether it works before Modal's time runs out, and while the machine
  is used or working, `keepAlive` opens a connection through its Modal address
  every ten minutes, which starts Modal's idle time again. A working machine
  is kept alive at the next sweep after it said so.

#### What needs this computer to be on

Putting machines to sleep and keeping them awake while they work runs in the
FLUJO that made them. While that computer is off or FLUJO is closed:

| Machine | Asleep when unused | Kept awake while it works |
|---|---|---|
| Docker, sleep when idle | only by this FLUJO (it runs on this computer anyway) | yes, it simply keeps running |
| Modal, sleep when idle | by Modal itself, `idleMinutes` + 15 minutes after the last connection | no: a team working there alone is ended by Modal after that time; its data stays |
| Modal, always on | never | renewed before the 24-hour limit only while this computer is on; otherwise Modal ends it at 24 hours, and it is started again a minute after this FLUJO is back (or when it is used) |
| RunPod, sleep when idle | by RunPod itself at its stop time, `idleMinutes` + 30 minutes after the last push | no: it stops at that time even while it works |
| Fly, sleep when idle | by Fly's own proxy when no requests arrive | no, and not while this computer is on either: Fly decides by incoming requests, not by work, so pick always on for long work there |
| always on (Docker, RunPod, Fly) | never | yes |

A new power mode reaches a Modal sandbox at its next start (wake, restart,
update or renewal); until then the running sandbox keeps the idle timeout it
was started with. A machine switched to always on that Modal ends for that
reason is started again by the next sweep, without its idle timeout.

### Provider accounts

Stored installation-wide in `<data>/fleet/accounts.json`, every secret
encrypted with the same sealing as the machine key; secrets never reach the
browser. `POST /api/fleet/accounts` checks the key with the provider before
saving and returns a `FleetProblem` on refusal. Modal reads
`MODAL_TOKEN_ID`/`MODAL_TOKEN_SECRET` or the active `~/.modal.toml` profile as
an offered import (the person confirms). Docker needs no key; its check says
whether Docker is running.

Routes (#1886): `GET`/`POST /api/fleet/accounts` (`FleetAccountsInfo`;
`FleetAccountRequest` → `{account}`), `DELETE /api/fleet/accounts/[accountId]`
(machines made with it stay; FLUJO can change them again once the same account
is connected again),
`POST /api/fleet/accounts/[accountId]/check`, and
`GET`/`POST /api/fleet/accounts/modal-profile` (`FleetModalProfileOffer`;
`POST` imports). A refused key is not saved; when the provider cannot be
reached the account is saved as `unchecked` with the problem.

An account removed while machines need it stays in `accounts.json` as `removed`,
without its key. Every answer of a provider settles which removed account the
one that was read is: by its name at the provider (`identity`) when both are
known, otherwise by asking the provider whether it has one of those machines or
its data (`holds` of the adapter). So connecting it again gives the machines
back at once, or with the next reading when the provider could not be asked or
did not tell a name. The new account then also answers to the former id its
machines were made with (`formerIds`); another account never does. A removed
account whose machines are all gone is forgotten. `machines` in the overview
names what was made with each account, also what is still being made or cleaned
up.

The shown status and balance follow the provider by themselves (#1976).
Reading the overview (`GET /api/fleet`, or `GET /api/fleet/accounts`) reads an
account again when its last reading is older than its provider's window:
RunPod 5 minutes (the balance moves with use and top-ups), Modal and Fly.io
15 minutes (only whether the key still works), Docker 2 minutes (asked on this
computer). The read runs in the background: the answer never waits for it and
marks the account `reading`, and the page reads the overview again every 5
seconds until it has the new reading, also after a read of the overview fails.
Each account has at most one read at a
time; overview reads join it. "Check again" and making or deleting a machine
read the account again right after, or once more after a read already
running, so their answer always started after the click or the change
(several of them during one read share that one). Only a refusal of the key
itself (`PROVIDER_AUTH_REJECTED`, `PROVIDER_PERMISSION`) marks a saved account
`invalid`. Any other failed read (offline, a timeout, the provider's rate
limit `PROVIDER_QUOTA`, Docker not running, an unexpected provider answer)
keeps the last status, balance and `checkedAt` and adds `failedRead`
(`{ at, problem }`); the accounts list shows when the values were read and
when the last try failed. A read finishes against the key it started with: if
the key was replaced meanwhile, its answer is dropped. An answer without a
balance (RunPod's balance request failed while the key check passed) keeps the
last balance with `balanceReadAt`, shown as "read <time>", and keeps a
low-balance warning. The next try comes one window later, so a provider
that is down or rate limited is not asked more often; the first answer clears
`failedRead`. The windows are freshness times, not caps: nothing waits for
them and nothing has to be reset. A RunPod check is five small requests, so
one account costs at most one request a minute, far below RunPod's, Modal's
and Fly's rate limits. Reads start only when something reads the overview or
the accounts list: the page Machines, and the Ultrateam team and machine pickers
(`GET /api/fleet`); while nothing does, nothing is asked.

Checks:

- RunPod: the key must create pods, secrets and network volumes (a read-only
  key is refused with how to make a Read/Write key); identity and balance come
  from `myself { email clientBalance }`; under $1 a `PROVIDER_BALANCE_LOW`
  warning links the billing page. Under $5 the same warning says that RunPod
  makes the data volume of a new machine only with at least $5 in the
  account (RunPod answers "You must have at least $5 in your account to
  create a network volume"); a creation refused that way ends as
  `PROVIDER_BALANCE_LOW` and removes the pod it made.
- Modal: `TokenInfoGet` names the workspace; a token ID and secret that do not
  belong together are refused.
- Fly: `GET /v1/tokens/current`; a deploy token limited to apps is refused,
  because Fleet makes one app per machine (`fly tokens create org`).

### Copying logins, models and tool servers

`POST /api/fleet/machines/[machineId]/copy` sends the chosen items over the
link (scope `logins` for secrets, `manage` for the rest). The receiver stores
them through its own stores, so encryption stays per machine.

- **Several machines**: "Copy to them" under "Choose several" sends the same
  things to all chosen machines at the same time. The question about keys comes
  once and names every machine; each machine shows its own result as soon as
  it is done, and one that could not be reached can be tried again alone.
- **Keys typed in on the other machine**: a copy without keys leaves them
  where they are. An AI model or app that would lose one (its field is gone,
  a shared value stands there, or the address the key goes to is another one)
  is not replaced: it answers `KEY_STAYS`, shows as "Different there", and
  "Replace there" sends it once more with `replace: true`.
- **API keys, models, tool servers (with their environment), agents**: copied
  as they are. Tool servers that need a program not on the target are
  reported per server, never silently dropped.
- **Settings**: the picker lists the plain settings `copyRules.ts` allows
  (look, voice, tool server checks, how much runs at once and the like) that
  have a value here, in plain words; a copied setting replaces the same
  setting there.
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

### Keeping a machine in step (#1892)

"Keep up to date there" in a machine's details sends what the person changes
here to that machine by itself: AI models, apps, agents and settings, each
with its own switch, for the workspace that is open. It is the copy above,
repeated in one direction, not a merge:

- Every save is noticed where files are saved (`storedChanges.ts`). Ten seconds
  after the first one a pass compares everything of the chosen kinds with what
  went over last, and sends only what differs, in its newest state. So a
  burst of saves, a restart or a week away all end in one copy.
- FLUJO keeps no copy of what it sent, only two fingerprints per item: the
  item here and the item there when they last belonged together
  (`<data>/fleet/keep-in-step.json`). They are made without the keys inside;
  a second one covers the keys and is mixed with a secret of the machine that
  made it, so nobody can test a guessed key against it.
- The receiver (`POST /api/fleet/receive/in-step`, peer, scope `manage`, keys
  also `logins`) replaces an item only when it is still as the sender left it.
  An item that was there before and is different, was changed there, or was
  deleted there is left alone and named under "Not replaced on …" with
  "Replace there" or "Add again there". What is the same is recognised and
  not saved again. An app stays switched on or off as it is there.
- The receiver writes down what it stored for each sending workspace, before
  and after storing it, and the sender forgets its own fingerprint until the
  answer is here. So an answer that gets lost, or a FLUJO that stops in the
  middle, is not mistaken for a change the person made there. A sender that
  never got that answer still names the state from before; the receiver then
  goes by its own record alone, so what the person took back there meanwhile
  stays taken back, also when it had come with "Replace there".
- What was replaced is listed there under "Changed by other machines", where
  "Undo" brings the old one back, settings included.
- Deleting something here deletes nothing there.
- An app that gets another name here gets it there too, together with the
  agents that use it there. The item goes over with the name it had when it
  last went over (`formerly`). An app that was changed there keeps its name
  until "Replace there"; "Undo" there brings the old name back.
- Two machines may keep each other in step. The receiver writes down the
  sender's fingerprint, so nothing goes back and forth.
- Keys and passwords go along only after the person said yes for this machine;
  once no AI models, apps or agents are kept in step any more, the next time
  asks again. A key that is empty there is filled in. One the person entered
  there stays: what is sent without keys is stored with the key that is there.
  Where that key has no place any more (a shared value such as
  `${global:NAME}` stands there now, the field is gone, or the address the key
  goes to is another one), the item is listed as different until "Replace
  there". Removing a key here removes it there only when it came from here.
  Logins are not part of it: the Codex login already follows by itself once it
  was copied, and Antigravity sign-ins are never copied.
- An AI model or app that an agent needs, of a kind that is not kept in step,
  is added once when it is missing there and never replaced.
- Apps that come with FLUJO, its FLUJO agent as long as nobody edited it,
  outside agents connected here, and models and apps made by "Use here" belong
  to their machine and are left out. Agents with memory stay where they are,
  because each has a memory of its own; "Copy to it" takes one over, and the
  switch "Agents" says so.
- When `keep-in-step.json` is damaged and its copy too, both are moved aside
  (`.damaged`), everything is off, and the activity list says so.
- It never wakes a machine. A machine made by Fleet that sleeps is not called;
  one that cannot be reached is tried again after a minute, then less often,
  at most every ten minutes, and at once when it is heard of again. What
  failed or was left alone is asked again when it changes and once an hour.
  With nothing waiting there is no timer.
- A FLUJO before this feature does not know the call; the details then say that
  it has to be updated (`VERSION_MISMATCH`). The old copy route is not used
  instead, because it would replace what was changed there.
- The activity list gets one line per pass for what went over and one for what
  was not replaced (`in-step`).

### What needs you on your other machines
(#1914)

Questions, forms, approvals and Human steps of the linked machines stand in the
one list of open matters (`GET /api/needs-you`,
[human-input-waiting.md](../architecture/human-input-waiting.md)), next to those
of this machine. The chat list, Start and the page Machines read that list; there
is no second one.

- **Ids.** The machine's id and `~` stand in front of the ids of its matters,
  chats and helpers (`machineInId` in `src/shared/types/chatPage.ts`), and
  `@<workspace>~` behind it when the matter waits outside the default workspace
  there (`placeThere` takes both off again). Such a matter has `machine`: its id
  and name.
- **Asking** (`askForMatters.ts`). While a window shows open matters, every linked
  machine is asked by itself for
  `GET /api/needs-you?machines=none&workspaces=all`, so a slow one holds up no other: every 30 seconds, and up to 5 minutes apart while it is
  silent, however often the list is read. A cloud machine that sleeps is sent
  nothing. A machine on an older
  FLUJO, or one that does not let this FLUJO use its chats, is asked again when
  that changes.
- **Away** (`machineMatters.ts`). The last list of each machine is kept, also over
  a restart. While the machine does not answer, or was not asked for a while, its
  matters carry `knownAt`, and the page says from when they are. The list itself never waits for a machine.
- **Answering.** `POST /api/needs-you/{id}` passes the answer to the machine that
  asked, which wakes up for it when it is a cloud machine. The first answer
  counts. Who answers later is told `by`: the machine on which it was answered.
  When the machine cannot be reached, is locked or is too busy, this FLUJO keeps
  the answer (status 202), tries again with the same pauses and at the next sign
  of life, and goes on with it after a restart; no window has to stay open. Until
  the machine has it, the matter stays in the list with `answeredAt`. When it came
  too late, "What happened" on the page Machines says so (event `answer`).
- **In the chats.** A chat of another machine is in the list only while something
  waits there. Its page shows the open cards and "Open it there"; it is not
  renamed, moved or written to from here. One that could not finish leaves the
  list when it was opened or put away here.
- **Automations that fail there** (`failedAutomations.ts`). The machine adds the
  newest failed run of each automation, as long as nobody has seen it or it is
  still the last run. "Try again" and "Put away" act there.
- **Seen here is seen there.** What was opened or put away here is told to the
  machine with `PATCH /v1/chat/conversations/marks` when it is asked for its list
  the next time, also after it was away or this FLUJO was restarted. For an
  automation this counts for its older failed runs too (`olderFailures`). A
  machine that sleeps is not woken for it. An older FLUJO there takes it for the
  one run.
- **Asked once.** When an agent of another machine works in a chat here, its
  approval is asked in that chat. The same approval in the list of that machine is
  left out, because the one here `standsFor` it.
- **What travels and is kept.** The text of a question and the command of an
  approval go from machine to machine over the link, which is not encrypted
  between machines that reach each other by plain `http://` in the home network.
  The last lists and the answers that wait are plain text in
  `fleet/needs-you.json` in the data folder of the machine that shows them. The
  teams a machine named last are kept the same way in
  `fleet/teams-elsewhere.json`, so they stay in the list while it is away.
- **What is not in it.** What an agent with memory asks there is included only when
  that machine lets linked machines act for the person.

### Swarms across machines

- Ultrateam members get `machineId` (default: this machine), `model` and
  `effort`. A member on another machine runs its turns there through
  `/v1/chat/conversations` over the link; its board tools come back to this
  machine's board through the link (`/api/ultrateam/[teamId]/board`).
- A team started without a chat (from a linked machine or through
  `POST /api/ultrateam`) gets a chat with the built-in agent's tools, so its
  members on that machine have a shell and files. The tests a task was given
  out with run on the machine that holds the team (`teamGates.ts`, #1965).
- Members can be added, removed, given another model, effort or machine, or
  "replaced" (a fresh agent takes over the same board seat, which is how a
  failed member's work moves on, #1880).
- The team view has tabs **Members**, **Board**, **Messages** and **Graph**
  (an animated replay of the team's messages, #1870). It also shows a team
  on a linked machine (#1894): `UltrateamTeamDialog` (and
  `UltrateamTeamView`) take `machineId`, the machine that hosts the team, and
  `workspace`, its workspace there. It then reads and changes the team
  through this machine's `GET|PATCH /api/fleet/machines/[machineId]/teams/[teamId]?teamWorkspace=`
  and `GET .../events`, with the owner mark on every change; every member
  change works as for a team here. The machines a member can move to are the
  ones the team's machine names in its answer (`machines`), not this
  machine's own links; this machine is shown as "This machine". A linked
  machine without `impersonate` is offered only the team's machine and
  itself. The AIs of a machine that only the team's machine is linked to are
  read through it (`GET /api/ultrateam/models?machineId=&through=`). When
  the team's machine cannot name its machines, its reason is shown
  (`machinesProblem`). **Open chat** opens a member's chat where it
  lives: here as a link, or on the machine that holds it through
  `POST /api/fleet/machines/[machineId]/open {path: '/chat?conversation=…'}`,
  with the problem shown when it cannot.
- FACTORY cloud fleets keep their existing control door
  (`services/factory/fleetControl.ts`) and appear on the same map.
- `POST /api/fleet/swarms/[swarmId]/action` (owner, and scope `operate` from
  a linked machine) takes `FleetSwarmActionRequest`
  `{machineId, action: 'pause'|'resume'|'stop', workspace?}` and answers
  `FleetSwarmActionResult` `{ok, swarmId, machineId, action, status?,
  factoryRequestId?}`. On this machine a team is paused, resumed or stopped
  in its workspace (every workspace is searched without `workspace`); a
  FACTORY fleet gets a request through its control door (pause and resume
  only: stopping a fleet is refused with `INVALID_REQUEST`). On another
  machine a team goes through that machine's `PATCH /api/ultrateam/[teamId]`
  and a FACTORY fleet through that machine's own swarm action route. An
  unknown swarm answers 404 `SWARM_NOT_FOUND`. A linked machine may change
  only this machine's own swarms: a `machineId` of any other machine answers
  403 `SCOPE_DENIED`, so its `operate` never reaches a third machine through
  this one's links. The map event of every action names the swarm
  (`swarmId`), and so do starting or changing a team on another machine.

### Agent tools

The built-in FLUJO tool server gains: `fleet_machines` (list machines and
what they offer), `fleet_ask` (run an agent or model on a machine and return
its answer), `fleet_start_team` (start a team on a machine: exactly one
`lead`, exactly one `reviewer` and at least one `builder`, each with optional
`instructions`), `fleet_team` (status, message, also about one task
(`taskId`), `add-task` (`name`, `text`), `change-task` (`taskId` with `text`,
`acceptance`, `name` or `takenBack`), pause, resume, stop, and the
member changes `add-member`, `set-member`, `replace-member`, `retire-member`,
`stop-member` with `name`, `model`, `effort`, `memberMachineId`,
`instructions`), `fleet_copy` and `fleet_remove` (below), `fleet_power`
(wake or sleep a machine). They call this
FLUJO's own `/api/fleet/*` routes and mark every change as the person's own
(`X-Flujo-Owner-Action: 1`), which those routes require (#1894).

An agent changes another machine with two tools (#1917):

- `fleet_copy {machine, items: [{kind, name}], with_memories?, with_keys?}`
  copies agents, agents with memory (`agent_with_memory`),
  models and apps of this FLUJO there, with what they need. What is
  there already is updated, so an agent changes a thing here and copies it
  again. Making something only there stays with `fleet_ask`. Settings are the
  person's to copy, on the page Machines.
- `fleet_remove {machine, kind, name}` moves an agent, a model or an app
  there to the trash. Being in use is no reason to refuse: what uses it keeps
  naming it, the answer lists it (`usedBy`), and "Undo" or restoring it from
  the trash makes all of it work as before.
- Both need `manage` on that machine, and keys also `logins`. A name that
  fits nothing or several things answers with what there is; the agents an
  agent with memory is made of are not among it.
- With `with_keys` the copy is put together first. Then FLUJO asks the person
  in the chat of the run that called the tool, with the machine and every key
  that would go (the card `send_keys`, through the one approval gate), also
  when that chat needs no approvals. Without a yes nothing is copied; a run
  nobody watches is refused. When no key would travel nobody is asked.
- What they change counts as this machine's work there: it is in "Changed by
  other machines" on the other machine and can be taken back, also when the
  link allows `impersonate` (`byAgent` in `FleetReceiveRequest`,
  `asWorkOf` in `fleetCaller.ts`). For an agent with memory that includes its
  apps and each memory a copy changed. A Codex sign-in that replaced the one
  there is not listed and cannot be taken back: sign in again there. An older
  FLUJO keeps no such list, and the answer of the tool says so.
- `fleet_copy` has no time limit of its own: it waits for the person's yes and
  for the copy, until the run is stopped.

The default FLUJO agent lists them from version 4, copying and deleting from
version 5 (`DEFAULT_FLUJO_AGENT_VERSION` in
`src/backend/services/flow/defaultAgent.ts`). Saved agents move up on their
own (no tools, then the shell note, then the fleet tools); an
agent the person changed keeps its own tool list. The server still hides the
fleet tools in worker mode and for a bundled workload credential, and a tool
the server does not offer is never given to the model.

### Errors

Every failure is a `FleetProblem { code, message, detail?, action?, at }`.
`message` is plain language for the person; `detail` keeps the provider's or
peer's own words; `action` says what to do next. Nothing is swallowed: the
UI shows each problem where it happened (on the machine, the account or the
step). `ROUTE_MISMATCH` (502) means another machine answered at an address;
`PROGRAM_MISSING` (424) means a program FLUJO needs (tailscale, cloudflared) is
not on this computer, with how to install it. `APP_PROGRAM_MISSING` (424)
means the machine a copied app went to has no program the app starts with.
`APP_OFF_THERE` (404) means an app used from another machine is switched off or
deleted there.

## Provider rules followed

- Anthropic: the Claude login is the person's own and runs the unmodified
  Claude Code program on the person's own machines.
- OpenAI Codex: one refreshing home per login (see above); the app-server is
  never exposed, it runs over stdio inside FLUJO.
- Google Antigravity: never copied; agy is used as an agent that calls FLUJO
  tools, never as a raw model endpoint.
- Modal: data lives on a Modal Volume; running sandboxes that are still
  wanted are renewed before 24 h by starting a new sandbox on the same volume,
  and always-on sandboxes Modal ended are started again the same way.
- RunPod: the proxy address is public, so FLUJO answers there only to signed
  fleet requests; secrets are never written to volumes in plain text.
- Fly: suspend only for machines up to 2 GB; larger machines stop.

## Tracked separately in the epic

- Finding your FLUJOs through the GitHub or Google account of the package
  registry, with one-click linking (#1891).
- Two-way merging of one chat edited on two machines is not planned; chats
  can be opened remotely, copied and moved.

## Code map

| Module (`src/backend/services/fleet/`) | What | Issue |
|---|---|---|
| `errors.ts` | `FleetError`, `fleetProblem`, `problemFrom` | all |
| `sealing.ts` | `sealFleetSecret`, `openFleetSecret` (machine key, accounts, copied logins), `fleetSecretsView`, `protectFleetKey` (basic protection without a key store, moved to a key store by itself) | all, #1936 |
| `events.ts` | live fleet events for the page | all |
| `reachReports.ts` | what the activity list says about reaching a linked machine: away once, back once | #1947 |
| `relayPauses.ts` | relays left out of status reads for a machine that is away, and when that ends | #1947 |
| `identity.ts`, `links.ts`, `invites.ts`, `signing.ts`, `replayFloors.ts`, `scopes.ts`, `client.ts` (`fleetFetch`, `passOn`), `protocol/*`, `earlyAnswer.ts`, `inbox.ts`, `internalAuth.ts`, `overview.ts`, `open.ts` | identity, pairing, signed calls, reverse inbox, scopes, overview, opening another FLUJO | #1883, #1884 |
| `accounts.ts`, `machines.ts`, `providers/{docker,modal,runpod,fly}.ts`, `power.ts` (plus `machineRoutes.ts`, `providers/{types,request,image,index}.ts`) | provider accounts, cloud machines, sleep when idle | #1885, #1886 |
| `copy.ts`, `receive.ts`, `loginRoaming.ts`, `use.ts` | copying items and logins, using another machine's models and tools | #1887, #1884 |
| `copyRules.ts`, `copyShape.ts`, `programCheck.ts`, `codexLogin.ts`, `offers.ts`, `relayTokens.ts`, `relayHolders.ts`, `remoteWork.ts`, `askThere.ts`, `askUntilEnded.ts`, `answers.ts` | what may be copied and how it is shaped, the Codex login file, offers and the machine directory, relay tokens, asking and teams on another machine, route answers | #1887, #1884, #1890 |
| `swarms.ts`, `swarmActions.ts` + `services/ultrateam/*` | swarm summaries, pausing, resuming and stopping swarms on any machine, members across machines | #1889, #1894 |
| `challenge.ts`, `addressKinds.ts`, `routes.ts`, `machineCertificate.ts`, `listener.ts`, `pull.ts`, `tailscale.ts`, `cloudflared.ts`, `programRun.ts`, `reach.ts`, `reachStore.ts`, `advertised.ts`, `addressNotices.ts` | routes between machines: the address check, the home-network listener, Tailscale, Cloudflare tunnels, telling linked machines about new addresses | #1894 |
| `keepInStep.ts`, `inStepPass.ts`, `inStepItems.ts`, `inStepStore.ts`, `inStepChoices.ts`, `receiveInStep.ts` | keeping a machine in step: when a pass runs, what it sends, the items and their fingerprints, what is stored about them, what the page shows and changes, and the receiving side | #1892 |
| `machineChanges.ts`, `machineChangeActions.ts` | what another machine's work changed here, comparing it and taking it back | #1926 |
| `machineMatters.ts`, `askForMatters.ts` | what needs the person on the linked machines: the last known list of each, asking for it and answering there | #1914 |
| `introductions.ts`, `introductionStore.ts` | introducing linked machines to each other, telling them to forget a removed one, giving machines their names | #1945, #1946 |
| `mcp-servers/flujo/src/fleet*.ts` | agent tools | #1890 |
| `src/frontend/components/Fleet/*`, `src/app/fleet/*`, `src/frontend/i18n/catalogs/fleet.ts` | the page Machines | #1888 |

Other modules call each other only through the exported functions of these
files (`listLinks`, `getLink`, `createInvite`, `linkWithInvite`, `updateLink`,
`unlink`, `fleetFetch`, `fleetJson`, `readFleetPrincipal`, `localOrigin`,
`listAccountViews`, `ensureAwake`, `describeManaged`, `noteActivity`,
`listFleetSwarms`, `recordFleetEvent`, `sealFleetSecret`, `openFleetSecret`).

The whole of it is checked end to end by `scripts/fleet-two-machines.mjs`
(`--mode start` after `node scripts/run-next-build.mjs`): two throwaway
FLUJOs and a local stand-in AI (`scripts/team-journey/team-brain.mjs`, no key
and no cost). It links them, opens B through the view server, copies a model
to B without and with its key, uses B's model on A for a streamed chat, lists
B's tool servers and runs one from A, starts a team on B, finds it on A's map
and pauses, resumes and stops it from there, changes its members and its tasks, runs a team on A with one member
on B until it finishes, answers a step on A that waits on B (and reads on B who
answered), and unlinks. Every step prints PASS or FAIL;
`--proof-dir` keeps the results and both FLUJOs' logs. `scripts/fleet-line-out.mjs`
lets an agent of B work for a chat, an agent with two steps, an automation, `fleet_ask` and
a meeting of A while the line between them is out for up to 200 seconds, or while A or B is
killed: every tool runs once, the whole answer arrives, and nothing says before that it is
finished. The cloud side is
covered by `__tests__/fleet/fleetCreation.test.ts` (a whole creation against
a stand-in provider) and the opt-in RunPod check above.

The real cloud check (#1893), `scripts/fleet-cloud-real.mjs`, spends real
money and is never run by CI. A throwaway FLUJO on this computer gets a Claude
and a Codex model from the person's own data folder (still encrypted), links a
RunPod account and the local Modal login, makes `runpod-claude` (RunPod with a
GPU, or a similar one when RunPod has none free) and `modal-codex` (Modal,
small) from the official image of this version once that image exists, copies
the Claude model and the Codex login and model to them, and asks the built-in
FLUJO agent, running on Claude, in one chat message to start a team on each
with `fleet_start_team` and follow them with `fleet_team` to the end. An agy
model drives the chat only with `--agy`, since the agy sign-in stays on the
person's own computer; the plain team route is the last resort when the chat
starts no team. It keeps every machine step, the chats, the teams' final
answers, screenshots of the page Machines, costs and timings, and always cleans
up: both machines sleep and are deleted through Fleet, RunPod and Modal are
checked for leftovers, a refreshed Codex login is copied back to
`~/.codex/auth.json`, and the throwaway FLUJO and its data folder are removed.

### Addresses of cloud machines

`identity.ts` builds this machine's `addresses` from `FLUJO_FLEET_PUBLIC_URL`
(comma separated); on RunPod, where the address is known only after the pod
exists, from `RUNPOD_POD_ID` as `https://<RUNPOD_POD_ID>-4200.proxy.runpod.net`;
and from the addresses the reach parts found (`advertised.ts`: the home-network
listener, Tailscale, a Cloudflare tunnel, and the provider address the managing
machine told it, see "Routes between machines"). An address is an `https`
origin, or `http` on this computer or a private home-network IPv4 address
(`fleetAddress`). The card lists them public first, then Tailscale, then the
home network, then loopback. The kind comes from `FLUJO_FLEET_KIND` (`docker`,
`modal`, `runpod`, `fly`), otherwise `desktop`.

### Team API used across machines (#1889, #1890)

- `POST /api/ultrateam` `{goal, members[{name, role, model?, effort?, machineId?, instructions?}], checklist?, title?, conversationId?, folder?}`
  starts a team without a chat command and answers `{teamId, conversationId}`
  (a new chat is created when no `conversationId` is given).
- `PATCH /api/ultrateam/[teamId]` actions: `pause`, `resume`, `stop`,
  `message {text, taskId?}` (to the lead), `add-task {name, text}` (a further
  part of the job for a builder), `change-task {taskId, text?, acceptance?, name?,
  takenBack?}` (a task that is already given out: its text, who has it, `null` for
  nobody, or whether it is taken back), `add-member {member}`, `set-member {name,
  model?, effort?, machineId?, instructions?}`, `replace-member {name, model?,
  effort?, machineId?}`, `retire-member {name}`.
- `GET /api/ultrateam/[teamId]/events?after=<cursor>&limit=<n>` pages the
  team's whole event history for the Messages and Graph tabs.
- `GET /api/ultrateam/[teamId]` answers `{team, machines?, machinesProblem?}`:
  `machines` (`UltrateamMachineChoice[]`, `{machineId, name}`) are the linked
  machines a member can be placed on as this machine names them (a linked
  machine asking sees only itself), and `machinesProblem` is the reason they
  could not be read.
- Work a linked machine started can place members only on the team's
  machine or on that linked machine itself: a team start (`POST`, or the
  chat's `team_start`), `add-member`, `set-member` and `replace-member` with
  any other `machineId` answer 403 and change nothing (`checkMemberMachine`
  in `src/backend/services/ultrateam/teamMembers.ts`).

## Routes between machines (as T3 Code does it)

A machine can have several routes at once. Every route is only a hint: the
caller checks that the answer is signed by the machine it expects before it
sends anything that matters, and uses the fastest route that works.

| Route | What sits in between | Needs |
|---|---|---|
| Direct | nothing (cloud FLUJOs have a public HTTPS address) | — |
| Home network | nothing; an opt-in listener that answers only the signed `/api/fleet/protocol/*` routes on the local network, encrypted with the machine's own key | "In the home network" |
| Tailscale | the person's tailnet (`tailscale serve` pointing the machine's tailnet HTTPS name at the protocol-only listener, never at FLUJO's own port) | Tailscale on both machines (free personal plan) |
| Cloudflare tunnel | Cloudflare's edge via `cloudflared` started by FLUJO; it points at the protocol-only listener, so only the signed protocol routes answer outside requests | `cloudflared` on this computer; nothing else for a quick tunnel, or the person's own Cloudflare named tunnel |
| Reverse inbox / relay | one of the person's own cloud FLUJOs | a linked cloud FLUJO |

Current addresses are published through the registry device directory (#1891)
when the person signed in with GitHub or Google there. The registry is only the
control plane (who belongs to whom, current addresses, link approvals); chats,
tool calls and screens never pass through it, so it keeps scaling to zero.

### Address check (#1894)

- `GET /api/fleet/protocol/card?challenge=<nonce>&address=<origin>` answers the
  signed card plus `challenge: FleetRouteChallengeAnswer {nonce, address,
  signature}`: Ed25519 by the machine key over
  `flujo-fleet-route:v1\n<nonce>\n<address>`, where `address` is the origin the
  caller says it used. The nonce is 16 to 64 characters of `A-Z a-z 0-9 _ -`;
  without a usable nonce or address the plain card comes back.
- Before the first signed call on an address, and again when a call there did
  not arrive or 30 minutes passed, the caller sends a fresh challenge (8 s at
  most) and checks the card's machine id and key against the link
  (`checkChallengeAnswer` in `challenge.ts`). Checked addresses are kept in
  memory with how long the check took (`routes.ts`); a newer card in the answer
  (same key, later `issuedAt`) replaces the stored one.
- `sendDirect` tries checked addresses fastest first; unchecked ones are
  checked side by side and used in the order they answer. A call that does not
  arrive at one address falls back to the next.
- An address that failed a moment ago is not checked again while a call
  waits for it: the call goes to the open line first. Once its pause is over
  (15 s, 1 minute, then 5 minutes after repeated failures) it is checked again
  in the background, and the next call uses it as soon as it answers. When
  neither the checked addresses nor the open line took the call, a machine
  last reached through a relay gets the relays first and then its failed
  addresses checked; any other machine gets its failed addresses checked
  first, so one lost call never sends the next one through (and wakes)
  another machine.
- When many machines are away, the calls that look for them share the checks of
  the relays: a relay's address where any check found nobody since this call
  began is not checked again. The addresses of the machine itself are always
  checked again before FLUJO says that it cannot be reached, so a message to a
  machine that just came back arrives. Only a read that is sent again leaves
  out an address where nobody was found since the read began.
- Relays are looked for side by side, already while the machine itself has not
  answered its check for one second, and the machine itself already while the
  relays it was last reached through have not. An address where no computer
  takes the connection within four seconds counts as away; one that takes it has
  eight seconds for its answer. So a call that finds nobody ends after about
  five seconds, however many machines are linked.
- Relays are tried in this order: up to three machines that keep an open line
  here, then up to three machines with an address (in both, the one that passed
  the call on last time first),
  first at their checked addresses, then, when none took the call, at all
  others: they are checked side by side and used in the order they answer. A relay that sleeps when idle and was not heard from within
  its idle minutes is left alone, unless it passed calls on last time.
- A relay that could not pass a call on to a machine is paused for that
  machine for a while, so a machine that is away does not cost every relay a
  call on every read of the page Machines: 1 minute, doubling to 10 minutes
  (`relayPauses.ts`). A relay that has no link with the machine at all says so
  in its refusal (`FleetProblem.notLinkedWith`, still `PEER_UNREACHABLE` with
  the undelivered mark, so older FLUJOs read it as before) and is paused for
  10 minutes, doubling to 30; within one call it is not asked again either.
  - Only status reads (`background` calls) leave a paused relay out. A call a
    person makes still tries it, after the others, so a machine that came
    back behind a relay is reached at once.
  - The relay that passed calls on to that machine last time is paused only
    when it has no link with it. It is saved as
    `FleetLinkRecord.lastRelayVia`, so this holds after a restart too.
  - A pause counts only for calls that started after it was set, so the
    retries of one read never skip a relay because its first try failed there.
  - A refusal that only says the call carries keys and the machine's open line
    on the relay runs over plain http (`FleetProblem.needsEncryptedRoute`)
    pauses nothing: the caller says keys need an encrypted route, and the
    machine does not count as away.
  - Every pause ends by itself. All pauses for a machine end as soon as any
    route reaches it, and a relay's pauses end when it is linked again or
    sends a newer card.
- An address where another machine answers is skipped for 10 minutes and
  reported once as `ROUTE_MISMATCH` (status 502) on the fleet event stream;
  a learned address that did so is forgotten.
- Plain-http home-network addresses, the only ones an older FLUJO offers, are
  not encrypted. Calls that can carry keys or logins never use them (`carriesSecrets`: `/api/fleet/receive`,
  `/api/fleet/logins/**`, every path that needs `logins` or `manage`, and the
  whole interface, which needs `impersonate`); those calls use an https route,
  an encrypted open line or a relay instead. A copy that carries no keys or
  logins goes to `/api/fleet/receive?keys=none` and may use them.
  When only plain routes of the machine itself were left for such a call (or
  of a relay, when the machine has no encrypted address of its own), the
  problem says so: keys, logins and screens only travel over an encrypted
  route, so update the machine that runs an older FLUJO, turn on Tailscale on
  both machines (in the same tailnet: a
  Tailscale address only answers devices in it), or a Cloudflare tunnel on
  either one.
- A machine that sleeps when idle and cannot reach another one says why when
  that one keeps no open line on it: the other machine only keeps the line
  while it uses this one. The advice is to use this machine from there once,
  or to set it to always on.
- When no known address answers, the caller asks up to 3 of its other linked
  machines, at most once a minute per machine,
  `GET /api/fleet/reach/card?machineId=<id>` (through any route, scope
  `read`). Their answers are hints: each new address is checked as above
  before use and kept on the link as `learnedAddresses` (at most 8). Those
  calls never start another such search.

### Encrypted on the home network (#1915)

- Calls to `https://<private address>:<port>` run over TLS 1.3 with the
  machine's own Ed25519 key as its certificate (`machineCertificate.ts`). There
  is no certificate authority, no other secret and nothing to set up. The
  caller already has the other machine's public key: it trusts one issuer
  only, made on the spot from that key, so TLS itself ends the connection
  before the first byte of the call when whoever answers does not hold the
  key. Names and dates in the certificate mean nothing, so a wrong clock
  breaks nothing. Every machine has its own connections (`peerKey` in
  `patientFetch.ts`), never shared with another one.
- The listener answers both ways on its one port: the first byte tells an
  encrypted connection from a plain one, so Windows asks its firewall question
  once and older FLUJOs and the programs on this computer keep working.
- The signed card names these addresses in `encryptedAddresses`, apart from
  `addresses`, which stay `http://` for older FLUJOs. Only the card of an older
  FLUJO has no such field; it is empty while the home network is off. Once a
  card names some, a FLUJO calls that machine encrypted at every home-network
  address it knows, also at one the card does not name (the invite's address or
  a learned one, when a router, container or virtual machine passes the port
  on). Only an address the card itself offers as `http://` and not encrypted is
  still called plain (`linkAddresses` in `inbox.ts`; `knownAddresses` is the
  full list, for what is told to others).
- A home-network address a person set in `FLUJO_FLEET_PUBLIC_URL` is tried
  encrypted by the machine itself (`checkSetAddresses`, when it starts, when
  its listener opens and every five minutes) and joins `encryptedAddresses`
  where it answers with its own key, however it was written. No card goes out
  before the first check, and an address that worked leaves the card only after
  three checks in a row failed. Where it does not, the page Machines says
  on both machines that keys, logins and screens need "In the home network".
- Machines that were linked before the update move over by themselves: the
  changed card is sent like any other change of address, and an open line is
  opened again encrypted within a minute. An invite still names the
  `http://` address; the joining FLUJO first reads the signed card there and
  sends the pairing request encrypted when the card offers it.
- Someone else at an encrypted address counts as `ROUTE_MISMATCH`, and nothing
  is sent there. When that address answers, but not encrypted, only the signed
  card is read from the plain side, so a machine that went back to an older
  version is found again; keys, logins and screens wait for an encrypted route.
  A call that finds a newer card that way tries again with what the card says
  before it gives up, so the first call after an update already goes through.
- `homeNetworkNotEncrypted` in `FleetMachineView` says why calls at home are not
  encrypted, and the machine's details tell the person: it runs an older FLUJO,
  it only answers at a plain address, or it only reaches this FLUJO at one.

### Home-network listener (#1894)

- Setting "In the home network" ("How other machines reach this computer"), off by default, in
  `<data>/fleet/reach.json` (installation-wide, with the other fleet files).
- A small `node:http` server (`listener.ts`) answers only
  `/api/fleet/protocol/*` with `GET`, `HEAD` or `POST`, plus the pull reads
  below, by passing each request to this FLUJO's own loopback origin
  (`localOrigin()`) and streaming both ways, server-sent events included.
  Everything else answers 404. It drops hop-by-hop headers, `Forwarded`,
  `X-Forwarded-*`, `X-Real-IP`, `CF-*`, cookies, `Authorization`, owner headers
  and `X-Flujo-Fleet-Internal` from outside, and sets `Host` to the loopback
  origin. Answers keep only the headers the fleet protocol reads
  (`PROTOCOL_ANSWER_HEADERS` in `wire.ts`: content type, length, compression,
  caching, `X-Accel-Buffering` and four fleet marks: `x-flujo-fleet-rpc`,
  `-framed`, `-problem` and `-undelivered`). So what FLUJO's server adds to a
  protocol answer for this computer's own screen, such as its browser
  permission for `http://localhost:4200` and `Vary`, does not pass the door,
  not even on the public card. A call's real answer is not trimmed: it travels
  inside the early answer with the headers its route gave, less transport
  ones (cookies, `Vary`, `Location` and that browser permission too), because
  opening another FLUJO hands them to the browser, and only the linked machine
  that signed the call gets it. Cloud machines (RunPod, Fly) have no such
  door: their provider's proxy reaches FLUJO's server directly, so their
  protocol answers keep what the server adds; the card is public there anyway,
  pairing needs an invite and the other protocol routes a signature. When this
  FLUJO does not answer it says 502 without the fleet marks, so a read tries
  its next route; when FLUJO refused the connection, the 502 also carries
  `x-flujo-fleet-undelivered`, so a change may go on too.
- Port: the one kept in `reach.json`, else the first free of 4210 to 4219,
  else any free port; a port where another program already answers on
  127.0.0.1 is skipped. With the home-network setting on it listens on every
  address (`0.0.0.0`); when only Tailscale or a tunnel need it, on 127.0.0.1.
- The card offers `http://<address>:<port>`, and the same address with `https`
  in `encryptedAddresses`, for each private IPv4 address
  (10/8, 172.16/12, 192.168/16) of an interface that is up; link-local and
  Tailscale's 100.64/10 addresses are left out. Real adapters come first, then
  other Hyper-V switches; switches that only reach this computer's own virtual
  machines and containers (Hyper-V's Default Switch, WSL, Docker, VirtualBox
  and VMware host-only networks) are left out when any other address exists.
- The listener lets this FLUJO think as long as it needs; the caller
  going away ends the call.
- **Windows may ask once whether to let FLUJO (Node.js) through the firewall.**
  Allow it for private networks; on a public network the listener stays
  unreachable from other computers.
- A listener that stops is started again with a growing pause (1 s doubling to
  60 s); switching every reach setting off closes it.

### Tailscale (#1894)

- "Reach this FLUJO over Tailscale". FLUJO finds the command line at
  `FLUJO_TAILSCALE`, on the `PATH`, or where the installers put it
  (`%ProgramFiles%\Tailscale\tailscale.exe`, the macOS app, `/usr/bin`), reads
  `tailscale status --json` (signed in when `BackendState` is `Running`), then
  runs `tailscale serve --bg --https=<port> http://127.0.0.1:<listener port>`.
  The port is 443, or 8443 or 10000 when the person already serves something
  else there; FLUJO's own port is never shared.
- The card offers `https://<machine>.<tailnet>.ts.net` (with `:<port>` when not
  443). The entry FLUJO added is kept in `reach.json`; turning the setting off
  runs `tailscale serve --https=<port> off` for that entry only, and only while
  it still points at the listener.
- FLUJO reads `tailscale serve status --json` before every change. When that
  fails, times out or cannot be read, or Tailscale is not connected, FLUJO
  changes nothing (it never takes a port it cannot see is free and never
  removes an entry it cannot see is its own), shows the problem and asks
  again on its next check. While its own entry in `reach.json` points at the
  same listener, sharing stays on: the tailnet address stays on the card and
  linked machines are not told about a change, and the problem shows next to
  it until a check reads the status again.
- Problems: not installed (`PROGRAM_MISSING`, link to tailscale.com/download),
  not signed in or not running, Serve or HTTPS certificates not allowed on the
  tailnet (the link Tailscale prints), and on Linux an operator that may not
  change Serve ("sudo tailscale set --operator=$USER"). It is checked again
  every 2 minutes. Tailscale is not installed on the computer this was built
  on: the tests use a stand-in command line that answers like the real one.

### Cloudflare tunnel (#1894)

- "Reach this FLUJO through a Cloudflare tunnel", quick or named. FLUJO finds
  `cloudflared` at the path in the setting, `FLUJO_CLOUDFLARED`, on the
  `PATH`, or where winget, Homebrew or Linux packages put it. It never
  downloads it: when missing the problem is `PROGRAM_MISSING` (status 424) with
  "winget install --id Cloudflare.cloudflared" (Homebrew on macOS) and a link to
  Cloudflare's download page.
- Quick: `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<listener
  port>`; the trycloudflare.com address is read from its output and offered
  once "Registered tunnel connection" appears. Named: `cloudflared tunnel
  --no-autoupdate run` with the token in `TUNNEL_TOKEN` (never on the command
  line); the address is `https://<public host name>`, which the person routes
  to `http://localhost:<listener port>` in Cloudflare. The token is sealed in
  `reach.json` and never sent back to the page.
- A tunnel that stops is started again after 2 s, doubling to 5 minutes (back
  to 2 s after it ran 2 minutes); the page shows how often. It stops when the
  setting goes off or FLUJO stops.
- Cloudflare's edge ends TLS, so Cloudflare can read the calls that pass (they
  stay signed). Tailscale and the home network do not pass through anyone.

**Quick tunnels hold every answer until it is complete.** Measured on
2026-12-21 with cloudflared 2026.12.2: headers arrived after about 1.5 s, but
the body of every streamed answer (server-sent events, NDJSON, octet streams,
plain text, also 130 KB of padding) arrived only when the answer ended.
Cloudflare also documents that quick tunnels have no uptime guarantee, allow
200 requests in flight and get a new address on every start. FLUJO therefore
reads answers through a `*.trycloudflare.com` address in pieces (`pull.ts`):

- The caller marks the request `x-flujo-fleet-pull: 1`. The listener sends it
  on and answers at once with a pull id and the first piece; the caller then
  asks `GET /api/fleet/protocol/pull?id=<id>&offset=<bytes read>`, which ends
  as soon as there is something new or after 20 s. A piece stays until the next
  read confirms it by its offset, so a repeated read is safe; `&cancel=1` stops
  the answer, and answers nobody read for a minute are stopped. The listener
  holds at most 8 MB per answer and pauses this FLUJO's answer beyond that.
- A pulled answer is asked from this FLUJO uncompressed (`accept-encoding:
  identity`): Cloudflare asks for gzip on every call and Next.js would
  compress, but the caller puts the pieces back together as raw bytes.
- Chat streams, the open line and team turns arrive while they are produced,
  a poll later. The page says so and recommends a named tunnel for everyday
  use; named tunnels and every other route stream directly.

### When addresses change (#1894)

- When this machine's addresses change (a new tunnel address, another
  home-network address, a cloud machine woken on a new address), every linked
  machine gets the new signed card: `POST /api/fleet/reach/card` with the
  `SignedFleetMachineCard`, as a signed fleet call through any route that
  works (scope `read`, answers `FleetReachCardNoticeResult {updated}`). It takes
  only the calling machine's own card, signed with the key it linked with.
  Which machines heard about which addresses is kept in `reach.json`;
  machines that are away are told again after 30 s, doubling to 10 minutes. A
  machine that cannot take the notice (an older FLUJO, a narrower link) is
  asked again only after the next change.
- A cloud machine cannot see its own provider address (Modal gives a sandbox a
  new one on every start). The machine that manages it sends
  `POST /api/fleet/reach/address {address}` (scope `operate`) whenever
  `managed.url` changes; the cloud machine takes it only when that address
  answers its own challenge, offers it on its card and checks it again every
  5 minutes (dropped after 3 failed checks).
- The same route says how the managing machine set the cloud machine to run:
  `POST /api/fleet/reach/address {power: {mode, idleMinutes}}`, sent once per
  change (kept in `reach.json` as `toldPowers`). A machine that sleeps when
  idle says so on its signed card (`FleetMachineCard.power`, kept as
  `toldPower` and offered again after a restart while the managing machine
  is still linked), and the card notice above takes it to every linked
  machine. They then keep their open line on it only while they used it
  within its idle minutes, or while an answer to it is still on its way, so
  other computers never keep it awake around the clock.
- The caller's side is the search described under "Address check".

These routes are checked for real with two throwaway FLUJOs by
`scripts/fleet-routes-check.mjs` (`--mode start` after a build,
`--cloudflared <path>` for the tunnel as well).

### Reach routes (#1894)

| Route | Who | Answer |
|---|---|---|
| `GET /api/fleet/reach` | owner (installation-wide) | `FleetReachView`: settings, listener, Tailscale, tunnel, addresses offered, linked machines not told yet |
| `PATCH /api/fleet/reach` `FleetReachPatch` | owner write | `FleetReachView` after the change was applied |
| `GET /api/fleet/reach/card?machineId=` | linked machine, `read` | `FleetReachCardAnswer` |
| `POST /api/fleet/reach/card` `SignedFleetMachineCard` | linked machine, `read` | `FleetReachCardNoticeResult` |
| `POST /api/fleet/reach/address` `{address?, power?}` | linked machine, `operate` | what it took (`{address?, power?}`) or `ROUTE_MISMATCH` |

The page Machines shows these settings under This computer
(`src/frontend/components/Fleet/ReachSettings.tsx`, words in
`src/frontend/i18n/catalogs/fleetReach.ts`).

| Module (`src/backend/services/fleet/`) | What |
|---|---|
| `challenge.ts`, `addressKinds.ts`, `routes.ts`, `patientFetch.ts` | the address check, kinds of address, which address a call uses, finding a machine again, the transport without a fixed time limit |
| `machineCertificate.ts` | the certificate a machine makes from its own key, and the one issuer a caller trusts for it |
| `listener.ts`, `pull.ts` | the protocol-only listener, reading answers through quick tunnels in pieces |
| `tailscale.ts`, `cloudflared.ts`, `programRun.ts` | the Tailscale and Cloudflare parts, running their command lines with a bounded wait |
| `reach.ts`, `reachStore.ts`, `advertised.ts`, `addressNotices.ts` | the reach settings and what runs for them, the addresses on the card, telling linked machines |

## The link part in detail (#1883, #1884)

### Owner routes of the link part (#1883, #1884)

All of them run in the browser of the person who owns this FLUJO (or as a
linked machine's call with the scope the table above names). They answer
`FleetProblem` bodies (`{error, problem}`) on failure, with the status from
`errors.ts`. Every write (`POST`, `PATCH` and `DELETE`, also without a
body) needs `Content-Type: application/json` and `X-Flujo-Owner-Action: 1`,
like every other owner write.

| Route | Answer |
|---|---|
| `GET /api/fleet` (at once, with what is known; `?refresh=1` asks every machine first and waits for it) | `FleetOverview` |
| `GET /api/fleet/events` (`?after=<event id>`) | server-sent events, `event: fleet`, `data: FleetEvent`; a `: ping` every 15 s; the stream ends after 10 minutes. For programs: the page hears the same events on the one stream of its browser (`/v1/chat/stream?fleet=<event id>`) |
| `POST /api/fleet/invites` `FleetInviteRequest {ttlMinutes?, scopes?, address?}` | 201 `FleetInvite` |
| `GET /api/fleet/links` | `{links: FleetLinkRecord[]}` (revoked ones left out) |
| `POST /api/fleet/links` `FleetLinkRequest` | 201 `FleetLinkResult {link, fingerprint, inviteFingerprint}` |
| `PATCH /api/fleet/links/[machineId]` `{name?, scopesGranted?}` | `{link}` |
| `DELETE /api/fleet/links/[machineId]` | `FleetUnlinkResult {peerTold, problem?}` |
| `GET` / `PATCH /api/fleet/this` `{name}` | `FleetThisMachine` (signed card + fingerprint) |
| `GET /api/fleet/local/describe` (`?refresh=1` skips the 15-second copy) | `FleetLocalDescription` (what a linked machine sees with `read`) |
| `GET /api/fleet/machines/[machineId]/resources` | `FleetRemoteResources` of a linked machine |
| `POST /api/fleet/machines/[machineId]/open` `FleetOpenRequest {path?}` | `FleetOpenResult {url, expiresAt}` |
| `POST /api/fleet/links/preview` `{invite}` | `FleetLinkPreview` (read from the inviting machine's signed card; nothing is linked) |
| `POST /api/fleet/swarms/[swarmId]/action` `FleetSwarmActionRequest` | `FleetSwarmActionResult` |

- `FleetLocalDescription.counts.tools` counts tool servers, not single tools;
  `resources.tools` lists the tools of connected servers only (each server is
  asked for at most 3 seconds). A part that could not be read is listed in
  `problems` instead of failing the whole answer.
- `resources.meetings` lists the newest 200 meetings (id, title, last change,
  `running`), as `resources.chats` does for chats; `resources.older` says how
  many more of each there are. Second opinions of chats are left out: they
  belong to their chat. A machine on a FLUJO from
  before meetings were listed leaves `meetings` out; the page Machines then shows
  no Meetings tab for it.
- Unlinking tells the other machine first (at most 8 seconds), then revokes
  the link here whatever the answer: `peerTold: false` with the `problem`
  means the other machine still shows the link until it next calls. Revoked
  links keep their card with every scope removed for 30 days, so a late call
  is answered `LINK_REVOKED` instead of `NOT_LINKED`.
- Machine ids use lowercase base32 (`m_` + 26 of `a-z2-7`).

### Calls made by Fleet itself

- `fleetFetch(machineId, path, {background: true})` (and the matching
  `FleetRpcRequest.background`) marks status reads such as the overview's
  describe call. They neither wake a sleeping machine nor count as use, so a
  machine that sleeps when idle is not kept awake by the page Machines.
- Reads (`GET`, `HEAD`) try another working route when a direct route times out
  or its gateway stops waiting, and are tried again twice (after 0.3 s and 1 s)
  when the call never reached the other machine; changes are never sent twice. A
  change that may have arrived fails with `PEER_UNREACHABLE` saying it was
  not sent again.
- The route order is direct (checked and new addresses), then the reverse
  inbox when the other machine keeps one open here, then the relays (up to
  three machines with an open line here, then up to three machines with an
  address both are linked with) and the addresses that failed a moment ago and what the
  machine's other links know, in the order "Address check" describes.
  `FleetLinkRecord.lastRoute` and `lastSeenAt` record the route that last
  worked, and `lastRelayVia` the relay when that route was a relay.
- A machine keeps an inbox open on a linked machine when it has no public
  address of its own and the other one has one; on a machine that sleeps
  when idle (as this machine set it up, or as its own card says) only while it
  was used within its idle minutes or an answer to it is still on its way.
  Each inbox stream lasts 50 seconds; a call waits at most 10 seconds for the
  next one.
- Problems and activity lines name a linked machine the way this machine
  calls it (its name here, else its own name).
- The newest 500 lines of the activity list are kept in `fleet/events.json`
  with their ids, so the list survives a restart and an event stream goes on
  after its last line. Calls between machines (`rpc`, the pulses on the map)
  and the steps of making a machine are only kept in memory and never take the
  place of a line. A burst is saved once, after two seconds, and a FLUJO that
  shuts down saves what is left while it stops its tool servers. A line in the
  file that cannot be used is left out; a damaged file starts an empty list.
  While the file cannot be read, Fleet works and lists what happens now, tries
  again with growing pauses, never writes over the file, and adds the saved
  lines once it can read them.
- A machine no route reaches ("cannot be reached right now", or an open line
  this machine keeps there that cannot connect) is put on the activity list
  once, and once more as a `machine.reachable` event ("can be reached again")
  when any route reaches it, however often the page, the open lines or the
  relays try it in between (#1947). `FleetLinkRecord.unreachableSince` keeps
  that it is away, so a restart neither repeats the first line nor loses the
  second; linking the machine again starts afresh.
- A machine that takes too long to answer is slow, not away. Its timeout is
  listed once. A busy machine often answers everything but one kind of request,
  so the "answers again" line comes when that kind works again, or when nothing
  took too long for half an hour. `FleetLinkRecord.slowSince` and `slowKinds`
  keep that state across a restart. Every other
  problem with a linked machine is put on the list once until the machine
  answers again.
- In multi-user mode a linked machine's loopback call acts as the
  installation's first active admin; without one, or with a damaged accounts
  file, the call is refused with `PEER_REFUSED` saying so.
- The protocol handlers live in one module, `protocol.ts`; the route files
  under `src/app/api/fleet/protocol/*/route.ts` only call it.
- `FLUJO_FLEET_JOIN` is read once when FLUJO starts (`runtime.ts`) and
  registered as an invite that lives 30 minutes from then.

### Opening another FLUJO: limits

- WebSocket upgrades are not carried; the view answers 501 to them. Pages,
  API calls and server-sent events work. A FLUJO started with `next dev`
  therefore loses its live reload inside the view, nothing else.
- Request bodies are limited to 100 MB; the first byte of an answer may take
  up to 5 minutes. Cookies set by the other FLUJO are kept on the
  `<machineId>.localhost` host (their `Domain` is removed).
- In the desktop app (`desktop/src/links.mjs`) the view of another machine
  (`http://m_<26 letters>.localhost:<port>`) opens in a window of the app
  when FLUJO's own page (or that machine's view itself) opens it, also when
  the page asks for no opener. That window keeps to that machine's view
  (the same host and port) and FLUJO's own pages; another machine's view, a
  program on another port and any other address go to the browser.
  The view never gets the microphone, notifications or files: those stay
  with FLUJO's own pages.
- Without a valid cookie the view shows a short page in the person's
  language saying the link has expired and how to open the machine again.
- `GET /api/ultrateam/models[?machineId=[&through=]]` lists the AIs a member
  can use on this machine, or on a linked machine through the link, each
  with the efforts that AI offers (`UltrateamModelChoice`). With `through`
  the list is read through that linked machine (the one that hosts a team
  and is linked to `machineId` itself); `through` without `machineId` is
  400.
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
  that agent also fails 3 times in a row, the member rests: it is shown as
  failed with its last error, the lead's chat gets a note naming
  `team_member {action:"replace"}`, and the rest of the team goes on. After
  15 minutes (`FAILED_REST_MS`) the sweep lets it try again by itself, so a
  passing outage never stops it for good (#1894). A member that keeps
  failing rests longer each time (15, 30, 60 minutes, at most 2 hours:
  `restAfter`, `FAILED_REST_MAX_MS`; the record keeps `rests` and
  `failed.restMs`) and only its first rest is told in the chat; one turn
  that works forgets the rests.
- `retire-member` takes only a builder with no open task; the answer for a
  member that owns open work says to replace it instead. The lead, the one
  reviewer and the last builder stay. The member is marked as leaving before
  its open work is looked up and the mark is taken back when it owns work,
  so nothing can be given to it in between. When its open work cannot be
  looked up, the mark is taken back too and the answer (409) says to try
  again in a moment. A member who left takes no new
  work: `factory_assign` to it is refused in plain words, `factory_status`
  shows its seat as `retired`, and the lead hears once of each open task
  still given to it (#1894).
- Each running turn holds its own mark, so an old turn that ends late (after
  a stop that timed out) never clears the mark of the agent that now holds
  the seat.
- `add-member` takes builders only and starts the new member at once: its
  board tools are registered on the live team and its loop runs.
### Members on other machines (#1889)
A member with `machineId` runs its turns on that machine; the team, its
board and its lead stay on the machine that started the team ("home").
- Home sends each turn with `fleetFetch(machineId, 'POST
  /api/ultrateam/remote/turn', RemoteTurnRequest)`. The machine answers a
  stream of lines (`application/x-ndjson`): `started`, `alive` every 15
  seconds, and one `result` with the turn's outcome. No line for 90 seconds
  ends the turn as a lost connection. A machine that cannot be reached, is
  off, busy or starting, answers 5xx, 408, 423, 425 or 429, loses contact or
  ends without a result is waited for (`unreachable`, `isPassingProblem` in
  `remoteMembers.ts`): home tries the same turn again with waits that double
  from 30 seconds to at most 10 minutes, shows "FLUJO tries again by itself
  in … seconds" as the member's last error, and never counts it against the
  agent or gives the seat a fresh one (#1894). When a member's machine stays
  out of reach for 30 minutes, the chat gets one note per outage naming
  `team_member {action:"replace", name, machineId:""}` to bring the member
  home. A lasting refusal (the link is gone, a scope is missing, the request
  does not fit) and a turn that ran there and failed count as failed turns
  as usual, so the member rests and the chat hears of it. When a person stops the member, home sends `DELETE
  /api/ultrateam/remote/turn?teamId=&member=`.
- The machine runs the turn as a child of one chat per team
  (`fleet-team-<hash of home and team>`), created on first use with the
  member's AI, so the turns stay readable there.
- The member's board tools are a relay: on the machine they are a tool set
  whose `tools/list` and `tools/call` go home through `fleetFetch` to `POST
  /api/ultrateam/[teamId]/members/[member]/board` (JSON-RPC, MCP shaped).
  Home answers only the machine the member runs on and runs every call as
  that member. A member moved while a turn runs keeps that turn where it
  started: home also answers the machine of the running turn until it ends.
- Both routes need the link's `chat` scope; `GET /api/ultrateam/models` needs
  `read`, and a linked machine may read only this machine's own list (a
  `machineId` of another machine answers 403 `SCOPE_DENIED`); `PATCH /api/ultrateam/[teamId]` needs `operate`. These are rules for
  `FLEET_SCOPE_RULES`.
- These two routes are what the bullets in "Swarms across machines" above
  call `/v1/chat/conversations` and `/api/ultrateam/[teamId]/board`: a
  member's turn needs the team's board tools in the same run, which the plain
  chat API does not carry.
### Swarm summaries
`listFleetSwarms({ machineId?, now? })` in `swarms.ts` answers the Ultrateams
of every workspace on this machine (working and paused ones, and ended ones
from the last 24 hours) and, when a FACTORY fleet server is set up, its
fleets. Each team is read with `ultrateamFleetSummary`, without its messages or
event history. When a team finishes (after its answer reached the chat and its
last turn ended) or is stopped (after its turns were cut off), its summary is
saved in the team record before its board closes; later descriptions use only
that saved value. It is saved only when the board was really read; otherwise,
and for a record from an older FLUJO, the next description reads and saves it.
A FACTORY server that cannot be read is recorded once per 10 minutes as a
fleet `problem` event and leaves the teams in the answer.
`FleetSwarmSummary.workspace` names a team's workspace when it is not the
default one.
### Copy and receive on the wire (#1887)
- `POST /api/fleet/machines/[machineId]/copy` (owner) takes `FleetCopyRequest`
  `{items[{kind, id}], withSecrets?, withMemories?}` and answers
  `FleetCopyResult`: one result per item, each with the name it got on the
  other machine, who needed it (`neededBy`), a `notice` and what was `leftOut`.
  When any item failed, `problem` is `COPY_PARTIAL` with the count.
- What an item needs comes along and is named: an agent brings its models,
  tool servers and sub-agents; a fallback model its member models; a tool
  server its sampling model; a Codex model the Codex login (only with
  secrets). Settings first, then logins, models (members before the model
  that picks between them), tool servers, agents, agents with memory.
- Without `withSecrets` every key, secret variable, header, client secret and
  the user part of a model address is left out and listed in `leftOut`; the
  receiver keeps a key it already has. With it, keys travel in plain text
  inside the signed, encrypted link and the receiver encrypts them with its
  own key.
- Local-only fields never travel: folders, host path access, "expose as MCP
  server", OAuth tokens, an owner's credential binding, flow timestamps and
  persona ownership. Settings are copied only from an allow-list of plain
  settings (`copyRules.ts`).
- An agent with memory (a Persona, #1916; `enduringAgents/personaCopy.ts`)
  brings its settings, its role, the agents it owns, the shared agents and
  the apps it uses with the tools it may use there, and what it remembers.
  `withMemories: false` leaves the memories out. It keeps its id and the ids
  of what it owns, so the next copy updates it. After it was deleted there,
  it gets a new id, always the same one. Everything a Persona is travels
  encrypted, but needs only `manage`.
- Its memories (active ones and candidates) go over 100 at a time, each batch
  in a request of its own, so any number arrives. The newer version of a
  memory stays, and one forgotten or replaced here since the last copy is
  forgotten there too (only its id is sent).
- Sign-ins of its apps, open tasks, chats and automations stay here
  (`leftOut`). An app or agent that could not come along has its own failed
  line. While the Persona works there, the copy waits about 15 seconds, then
  says so.
- A copy without keys or logins is sent to `/api/fleet/receive?keys=none`,
  so it may travel over the home network; one with keys or logins only over
  an encrypted route (see "Address check"). A user name and password inside a
  model's address or a tool server's address count as a login: without
  secrets they are left out and listed, with secrets the copy needs an
  encrypted route.
- `fleet_copy` sends `agent: {run?}` with it (#1917): each `id` may then be a
  name, and keys leave only after the person's yes in the chat of that run
  (`agentCopy.ts`). `byAgent` goes along to the receiver.
- The receiver, `POST /api/fleet/receive` (peer), takes `FleetReceiveRequest`
  `{withSecrets, items: FleetTransferItem[]}` and needs `manage`;
  each item carrying a key or login also needs `logins`. Everything lands in
  the default workspace through the normal stores. A model whose display name
  is taken gets "(from <machine>)", an agent " from <machine>". A tool server
  whose program is missing here is saved switched off (or the existing one is
  kept) and answered as `COPY_PARTIAL` naming the program to install.
- `POST /api/fleet/receive/in-step` (peer) takes `FleetInStepRequest`: the same
  items with the fingerprints the two machines last agreed on, and answers per
  item whether it was stored, was the same, or was left alone and why.
### Logins (#1887)
- **Codex (ChatGPT login)**: the machine that copies its login out is the
  login's home; receivers are copies and remember their home (`loginHomes`
  on the link). The state lives in `<data>/fleet/logins.json`.
- A watcher reads the login file once a minute (`LOGIN_ROAMING_INTERVAL_MS`).
  When this machine's login changed (Codex refreshed it), the new login goes
  to the home (from a copy) or to every copy (from the home) through
  `POST /api/fleet/logins/codex` (peer, scope `logins`, `FleetLoginEnvelope`
  in, `FleetLoginPushResult` out).
- Newer only: a login is kept only when its `last_refresh` is later than the
  one held. An older one is answered with `kept: 'mine'` and the newer login,
  which the sender then takes. The refresh token of every replaced login is
  remembered (as a hash, last 64), so a replaced token is never taken or sent
  again, even if an old file comes back.
- Never two refreshers: nobody refreshes on a timer, only Codex itself does
  when it runs, and every refresh reaches the others within a minute. A
  machine that is away keeps its place in the pending list and gets the
  newest login when it is back. A machine that is the home of its own login
  refuses to become someone else's copy (`LOGIN_NOT_COPYABLE`).
- Only the home copies the login out. A machine that holds a copy refuses to
  pass it on (`LOGIN_NOT_COPYABLE`, "copy the Codex login from <home>
  instead"), so it never becomes a second home that stops taking its home's
  refreshed logins. Once its home is unlinked, it may copy the login and
  becomes its home. This is decided once, before the copy: after a copy was
  delivered, the machine that sent it is always the login's home and keeps
  the receiver in its list of copies, the same as the receiver records it.
- **Claude**: `login` item `claude:<modelId>` copies a model whose key is a
  `claude setup-token`, with the notice that it is the person's own
  subscription and only travels between their own machines.
- **Antigravity**: refused with `LOGIN_NOT_COPYABLE` and the action "Sign in
  on that machine." A copied Antigravity model carries the same notice.
### Use another machine's models and tool servers here (#1884)
- `GET /api/fleet/offers` (peer, scope `read`) answers `FleetOffers`: the
  machine's models and agents under the names its `/v1/models` answers to
  (`model-<name>`, `flow-<name>`, fallback models by name) and its tool
  servers. Names only, never a key.
- `GET /api/fleet/directory` (owner) answers `{machines: FleetDirectoryEntry[]}`
  for every linked machine. Sleeping, starting or deleting machines are not
  woken or asked; a machine that does not answer is `offline` with its
  problem.
- `POST /api/fleet/machines/[machineId]/use` (owner) takes `FleetUseRequest`
  `{kind: 'model'|'agent'|'tool-server', id}` and answers `FleetUseResult`.
  - A model or agent becomes a **Fleet model** here (provider and adapter
    `fleet`, #1954): it runs on that machine, as that machine's agent, with
    that machine's tools. Its address is this FLUJO's relay
    `/api/fleet/machines/[machineId]/v1` and the model list and pickers name
    it "<model> · <machine>" with the name this FLUJO gives the machine
    (`linkName`, as on the page Machines). Renaming the machine renames its
    models (`fleetModelNames.ts`); a name the person chose stays. The model
    dialog calls it a model on another machine and its address and key cannot
    be edited. Using it again updates it.
  - Choosing a machine's model or agent as a guest of a chat or meeting makes
    a Fleet model the same way ([second opinions](../features/second-opinions.md)), so a
    guest and a chat with that model take the same path. Work a linked machine
    started here cannot add or run such a guest (`meetingAccess.ts`).
  - A Fleet model is never offered on to other machines (`offeredModel`). It
    is only for the person on this machine: work a linked machine started
    never runs one (`fleetModelRefusal`), an outside app's direct model call
    never finds one (`callerMayUseModel`, which also leaves them out of
    `/v1/models` for outside apps and MCP sampling), and a fallback policy
    skips such members for them. So no machine reaches a third machine through
    this one, and two machines cannot ask each other in a circle.
  - A Fleet model talks to its machine over the Responses API only, never
    Chat Completions (`__tests__/fleet/fleetNoChatCompletions.test.ts`). The
    Fleet adapter (`fleetAdapter.ts`, `fleetResponsesClient.ts`) sends the
    chat as the other machine keeps it: the person's messages and one answer
    per turn as `input` items, without this FLUJO's system prompt, tool calls
    or tool results, to this FLUJO's relay
    `/api/fleet/machines/[machineId]/v1/responses` with `stream: true` and
    `metadata.fleetAgent: "true"`.
  - Tools work both ways. The other machine runs the model with its own tools.
    The tools this chat offers (its tool servers, FLUJO's own tools, handoffs,
    and the tools an outside app offers, see
    [caller tools](../features/caller-tools.md)) travel along as `function` tools. Each
    says where it runs: on this machine, or on a third one, "in its app
    “notes”" (`appsElsewhere.ts`). A line below the message says from which
    machine the person chats and in which folder there the chat works
    (`folderThere`); the chat on the other machine has no folder of its own. When the model there calls one, the
    run there waits and the call arrives here as a `function_call` item; this
    FLUJO runs it like any tool call of the chat (`fleetCallerTools.ts`: this
    chat's approvals, hooks, timeouts and Stop) and sends the result back as a
    `function_call_output` item with `previous_response_id`, and the run there
    goes on. Waiting responses survive a restart on that machine. When the
    other machine no longer keeps one (`previous_response_not_found`, for
    example after it expired or its chat was deleted) the whole turn is sent
    again. A tool the chat offers that nothing here can run is
    refused before the turn starts, never dropped.
  - The other machine's tool steps arrive as `mcp_call` items and show in the
    chat like any agent's tool calls, named "<server> · <machine>", also in
    the opened step. A step of FLUJO's own helpers there has an empty
    `server_label` and is named after the machine. Results longer than 20,000
    characters are shortened (the whole result stays there). The answer
    carries `fleetRun`: "Open on <machine>" under it opens that conversation
    on the machine (`/api/fleet/machines/[machineId]/open`, which needs "Open"
    there).
  - The tokens the run there used come back in the Response `usage` and are
    recorded here like any answer's; `flujo_fleet_agent.contextUsage` gives the
    details of the chat the context the run there filled.
  - On the machine that has the model, `metadata.fleetAgent` counts only for a
    call through a fleet link whose link allows `models` or `impersonate`
    (`src/app/v1/responses/fleetAgent.ts`), the rights `fleet_ask` needs to ask
    its agents. Any other caller, even with "Other programs may use your AI models directly", gets an
    ordinary answer with its own tools. A `model-<name>` runs as a Quick Chat
    of that model, an agent as itself, with that machine's tools and the
    caller's. When this machine cannot read its tool servers to set up the
    Quick Chat, it tries again for a few seconds and then answers with a
    problem the chat can try again (`fleet_agent_unavailable`, `Retry-After`);
    a model it no longer offers is refused as not found. The conversation is
    kept there and the next turn continues it when the chat it sends matches
    (as for chat apps, `externalChatContinuity.ts`); after an edit or a new
    answer here the chat no longer matches and a new conversation starts from
    the chat as sent, so nothing there is overwritten. A response that waits
    for this machine (tool results or approvals) is kept there
    (`waitingResponses.ts`) for the machine that asked only, until it is
    continued or cancelled or the approval wait ends. A continuation goes on
    from where the answer before stopped (`resumeSeq`): what the run did in
    between is not lost, text already sent is not sent again, and an approval
    answered there in the meantime does not end it. A continuation that cannot
    start (no stream place came free in time) decides nothing and leaves the
    response kept, so the machine that asked can send it again. A run resumed
    after an approval goes on for the machine that asked, never with that
    FLUJO's own rights. An app that continues a response without sending its
    tools again still continues the run that waits for them.
  - The machine asks as often as this chat does ("When it asks you"), and at least as
    often as that machine demands itself: the
    Fleet model sends it as `metadata.requireApproval` with every turn. A tool
    step there that waits for an approval arrives as an
    `mcp_approval_request` item and asks a person in this chat, named
    "<tool> · <machine>", whatever this chat's own setting (that setting covers
    the tools that run here, never the other machine's); the answer goes back
    as an `mcp_approval_response` item and the run there goes on. With nobody
    here to ask (a run without a chat, or "fail" as the approval policy), the
    run there keeps waiting and its own chat can answer it.
  - Stop here stops the run there with
    `POST /v1/responses/{id}/cancel` through the relay; its conversation keeps
    what it did. So does a failure here while the run waits for this machine
    (a caller's tool that broke, an approval wait that ran out).
  - Nobody stops when only the line breaks, or when one of the two FLUJOs is
    closed or killed (`askUntilEnded.ts`, `src/app/v1/agentRuns/askedRuns.ts`).
    Every request has a number (`metadata.fleetAskId`), which the chat here
    saves before it asks (`linkedAsk.ts`). The run there goes on without a
    listener and is kept under its number for as long as its chat. The same
    number again begins nothing new: it tells everything the run did for this
    request and listens on. So this FLUJO asks again at once when the line
    broke, then with growing pauses and as soon as the machine is heard of
    again; the page says meanwhile that the machine cannot be reached
    (`waitsFor: 'machine'`). After a restart here the chat goes on with the
    number it saved. After one there the run goes on by itself, with the calls
    it had begun ([Work goes on by itself](../architecture/goes-on-by-itself.md)).
    A line on which nothing arrives for a minute, not even the sign of life that
    comes every 15 seconds, counts as broken too.
    A model that has no tools there is asked anew instead, because that changes
    nothing. `fleet_ask` does the same: its number stands with the tool call in
    the chat that asked (`linkedCalls`, `askThere.ts`). A FLUJO without these
    numbers is asked once, as before.
  - Only a whole answer counts as one. When the run was stopped or paused
    there, when that machine does not know the number any more, or when it is no
    longer linked, the turn here ends with that reason (`fleetModelError.ts`).
    The chat says so and offers to go on; the next step of an agent, a goal, a
    helper and an automation never get half an answer as a whole one.
  - When Quick Chat or the FLUJO connection is off there, the model still
    answers, without that machine's tools, and the chat says why once, in
    plain words. A machine that runs a FLUJO from before #1954 (no
    `flujo_fleet_agent` mark) answers a model without its own tools, and the
    chat says so. This chat's tools still work there (FLUJO 3.51.1 runs the
    model as a plain model call with them, so the card Test passes). When this
    chat offers tools such a machine cannot run (it
    refuses them, or an agent there starts its answer without the mark, which
    is noticed at once, not after the whole answer), the turn fails
    with "<machine> needs FLUJO <version> or newer for tools; update it on the
    page Machines." (`FLEET_CALLER_TOOLS_SINCE`) instead of answering without
    them. A machine without the Responses relay says it cannot run models for
    other machines.
  - What FLUJO itself says in such a chat is saved as a code with its values
    and shown in the language picked when the person reads it (#1967). A tool
    result that stayed on the other machine, or came here shortened
    (`flujo_dropped` on its `mcp_call` item), keeps its English text for the
    AI and carries `fleetText` beside it; "Raw" in the opened step shows the
    English text. A failure keeps its English message for outside apps and
    carries `fleet` in the chat's error (`FleetErrorText`). What the other
    machine gives as its reason shows under it in its own words. The Test
    window of a model uses the same words (`fleet` on the check's error). Work
    that goes on by itself, like a chat goal, tries again while the machine is
    off, locked or out of contact, and waits for the person when the link or
    the permission is gone (`PASSING_PROBLEMS`). A chat saved
    before, and a result shortened by an older machine, show their English
    text. The words are in `Chat/fleetTexts.ts`.
  - A Quick Chat of a Fleet model here adds no discovery tools, checklist or
    workflows of this machine and needs no FLUJO connection here: the model
    has those of its own machine. Apps the person adds still go along. It has
    no Finish step: the answer ends the turn, so no hand-off of this chat
    travels to the other machine as a tool.
  - Models saved by "Use here" before #1954 (provider `openai` with a relay
    address) become Fleet models when the models are read, keeping their relay
    key (`asFleetModel`). A model's machine is the one its id names: the relay
    address is rebuilt from it, so a model can never reach another machine's
    relay with its key.
  - A tool server becomes a streamable tool server pointing at
    `/api/fleet/machines/[machineId]/mcp/[server]`, which passes MCP requests
    (with their session headers) to the other machine's `/mcp-proxy/[server]`.
    A new app is saved under `<app>-<machine>` without an English `on`. If that
    key already belongs to any other app, the machine id makes it distinct;
    creating it is atomic, so another save that wins the same key is kept and
    this save reloads the list and chooses another key. Existing `-on-` keys
    stay unchanged. The Apps page, its windows, Quick Chat and the app pickers
    show `<app> · <current machine name>` without changing the saved key, so a
    machine rename follows everywhere. When two shown names would be alike, each
    app of another machine also shows the short machine id, as models do:
    `<app> · <machine> (abcdef)`. A name the person gave the app wins.
  - When the other machine is why such an app cannot be used (away, wrong
    clock, locked, too old, not allowed), the answer of the relay says so in
    `problem`, and the chat and the Apps page show that reason with a way to
    the machine. A chat waits up to 30 seconds after the break was noticed,
    then goes on without the app. When the machine answers again, its apps start
    by themselves (`startAppsOf`), so the next step has them. A new chat may be
    started with it meanwhile. A locked machine answers `/mcp-proxy/[server]`
    with 423 to linked machines.
  - Both relays accept only the relay token that "use here" created for that
    machine (`<data>/fleet/relay.json` keeps hashes only). Each token belongs
    to the one model or tool server it was made for, in its workspace: a
    model by its id, a tool server by the relay it points at, so renaming the
    tool server here keeps its token. Using that item here again updates it
    (a renamed tool server keeps its new name) and replaces its token; the old
    token stops only once the item is saved with the new one, so a failed save
    leaves it working. A token works only on the relay that item uses (a tool
    server's token reaches only its own tool server, never the models). Once
    the model or tool server is deleted or points elsewhere, its token is
    refused and forgotten (`relayHolders.ts`); when the models or tool servers
    cannot be read, the call fails with that problem and the token stays. The
    model or tool server stores it encrypted like any key. The relays are called over
    loopback by this FLUJO's own model adapter and tool client, which carry
    no sign-in; under owner sign-in and in multi-user mode `src/proxy.ts`
    and `withWorkspaceRoute` let such a call through only with a valid relay
    token for that machine (`checkFleetRelayRequest`), and only to the relay
    routes (models, responses and their cancel, tool servers). Unlinking a machine forgets its relay tokens, so its "use
    here" models and tool servers stop at once. Linking the same machine again
    (the same key, not only the same name) makes new tokens for all of them.
- On the other machine `/mcp-proxy/[server]` lets a linked machine with
  `tools` use every enabled tool server, exposed or not, except the built-in
  FLUJO tool server, which needs `impersonate`
  (`isServerExposed(name, {linkedMachine: scopes})`); ordinary local callers
  still need "expose as MCP server".
### Work on another machine (#1890)
- `POST /api/fleet/machines/[machineId]/ask` takes `FleetAskRequest` and
  answers `FleetAskResult`. It asks the named agent or model (by name or
  `callAs`), else the machine's default agent, through that machine's
  `/v1/chat/completions` without streaming, and waits as long as that
  machine works, or `timeoutSeconds` when given: then the call ends, the work
  there goes on, and the message names the conversation to ask in later. Only a
  Stop here stops it there too. Question and answer may have any length.
  `conversationId` continues the same conversation there.
- `POST /api/fleet/machines/[machineId]/teams` takes `FleetTeamStartRequest`
  and answers `FleetTeamStartResult` (201) through that machine's
  `POST /api/ultrateam`. `folder` is the path of a project of that machine
  (`GET /api/ultrateam/models` lists them); without it the team works in none.
- `GET|PATCH /api/fleet/machines/[machineId]/teams/[teamId]` reads a team or
  sends a `FleetTeamChangeRequest` through that machine's
  `/api/ultrateam/[teamId]`: `message {text}`, `add-task`, `change-task`, `pause`, `resume`, `stop`,
  `stop-member {member}`, and the member changes with the same bodies as
  `PATCH /api/ultrateam/[teamId]` (`add-member {member}`, `set-member`,
  `replace-member`, `retire-member` by `name`). The other machine checks a
  change against its `operate` scope. `?teamWorkspace=` names the team's
  workspace there (`?workspace=` would pick this machine's own workspace). A
  change that the FLUJO there does not know yet answers `VERSION_MISMATCH` and names the machine to update.
- `GET /api/fleet/machines/[machineId]/teams/[teamId]/events?after=&limit=&teamWorkspace=`
  pages that team's board history through that machine's
  `GET /api/ultrateam/[teamId]/events`, for the team view's Messages and
  Graph tabs.
- `ask`, `copy`, `use`, `teams` and `teams/[teamId]` (PATCH) are owner
  writes (#1894): each needs `Content-Type: application/json` and
  `X-Flujo-Owner-Action: 1`, and refuses a cross-site request, like
  `actions` and `open`. A linked machine reaches them only with
  `impersonate`.
- The fleet tools of the built-in FLUJO tool server
  (`mcp-servers/flujo/src/fleetTools.ts`) call these routes and
  `POST /api/fleet/machines/[machineId]/actions` (`fleet_power`). A machine is
  named by its name or id; every failure comes back as text: the message,
  the other side's words in brackets and "What to do: ...". They are not
  offered to a worker FLUJO or to a bundled workload credential, whose
  reviewed tool list does not include them.
### Owner routes the page Machines calls (#1888, #1894)
Every write sends `Content-Type: application/json` and `X-Flujo-Owner-Action: 1`
(`OWNER_ACTION_HEADERS`), DELETE included. A failure answers a `FleetProblem` in
one of two shapes, and the page reads both (`problemFromAnswer` in `api.ts`):
`{ error: message, problem }` (`fleetFailure` in `answers.ts`, `wire.ts`) and
`{ error: FleetProblem }` (`fleetFailure` in `machineRoutes.ts`: machines,
actions, accounts, the Modal login). The page never replaces a server problem
with its own words; problems it makes itself (no answer, a page that is not
JSON) are marked `madeHere`. The page keeps every path below in one place,
`FLEET_API` in `src/frontend/components/Fleet/api.ts` (the copy picker also
reads this FLUJO's own lists: `/api/model`, `/api/flow`, `/api/mcp/servers`),
and reads every answer with the contract types in `src/shared/types/fleet.ts`.
| Route | Body | Answer | Built in |
|---|---|---|---|
| `GET /api/fleet` | | `FleetOverview`, at once with what each machine said last (`lastSeenAt`); one that never answered has `stillReading: true`. A description older than 30 s is asked for again in the background, and the change stream tells `fleet` when the answer is different. The number of tools of each app comes from the last time FLUJO listed them, never from asking the app for this. `?refresh=1` asks every machine again and waits for the answers, which the page does after a `copy` or `swarm` event and after starting a team. Asked again while a read is on its way, the page reads once more after it (one more at most), so a change just saved always shows | #1883, #1894 |
| `GET /v1/chat/stream?fleet=<last id>` | | The one stream of a browser, which then also says `event: fleet` with one `FleetEvent`; the page reconnects with a growing pause (1 s … 30 s), and reloads the overview after each reconnect | #1883 |
| `POST /api/fleet/invites` | `FleetInviteRequest` (`{}`) | `FleetInvite`. Without an address in `inviteLink` the page offers to switch on the home network (`PATCH /api/fleet/reach {network: true}`) and asks again | #1883, #1894 |
| `GET /api/fleet/reach` | | `FleetReachView` ("How other machines reach this computer"; read when it is unfolded, then every 5 s while the tab is shown, skipping a tick while a read is on its way) | #1894 |
| `PATCH /api/fleet/reach` | `FleetReachPatch` | `FleetReachView`; a refused change stays on screen until the next save. The invite's `{network: true}` reads `settings.network` and `addresses` from the answer: on without a `network` address means this computer has no home-network address | #1894 |
| `POST /api/fleet/links/preview` | `{ invite }` | `FleetLinkPreview` (the invite's four words before linking). A FLUJO without the route (404 or 405, whatever the body) still links: the page then shows `inviteFingerprint` right after linking | #1883, #1894 |
| `POST /api/fleet/links` | `FleetLinkRequest` | `FleetLinkResult` | #1883 |
| `PATCH /api/fleet/links/[machineId]` | `FleetLinkPatch`: `{ name }` (rename) or `{ scopesGranted }` ("What it may do here") | `{ link }` | #1883, #1894 |
| `DELETE /api/fleet/links/[machineId]` | `{}` | `FleetUnlinkResult` (a cloud machine keeps running) | #1883 |
| `PATCH /api/fleet/this` | `{ name }` | `FleetThisMachine` (renames this FLUJO) | #1883 |
| `GET /api/fleet/introductions` | | `FleetIntroductionsView {enabled}` ("Introduce my machines to each other" under This computer; also in `FleetOverview.introductions`) | #1945 |
| `PATCH /api/fleet/introductions` | `{ enabled }` | `FleetIntroductionsView` | #1945 |
| `POST /api/fleet/machines/[machineId]/open` | `FleetOpenRequest` (`{}` opens the start page; `{ path }` asks for a page there: a team's chat, `/models` to sign in, `/automation/waves?view=teams` for FACTORY) | `FleetOpenResult` | #1884 |
| `GET /api/fleet/machines/[machineId]/resources` | | `FleetRemoteResources`: models, agents, tool servers, chats, Personas and (`meetings?`) meetings, names only. Wakes a machine that sleeps when idle; with `?wake=0` a sleeping one is sent nothing and the call fails | #1884, #1912 |
| `GET /api/fleet/linked` | | `{ machines: LinkedMachine[] }`: names, and since when one is away; asks no machine. Everybody who may use the workspace reads it, for the lists of AI models, agents and apps | |
| `GET /api/fleet/directory` | | `{ machines: FleetDirectoryEntry[] }`; "Use here" lists the `offers` of the chosen machine | #1884 |
| `POST /api/fleet/machines/[machineId]/use` | `FleetUseRequest` | `FleetUseResult` (201) | #1884 |
| `GET /api/fleet/machines` | | `FleetMachinesInfo` (sizes with cost hints, creations in progress) | #1885 |
| `DELETE /api/fleet/machines` | `{creationId}` | `{ok: true}`; takes a creation that stopped off the list for good; `MACHINE_BUSY` while it is still being made | #1885 |
| `POST /api/fleet/machines` | `FleetCreateMachineRequest` (`storage?` for RunPod) | 202 `FleetCreateMachineResult`; progress arrives as `machine.step` events with its `creationId`, and the page also reads `GET /api/fleet/machines` every few seconds while a creation runs | #1885 |
| `POST /api/fleet/machines/[machineId]/actions` | `FleetMachineAction` (`{ action: 'update' }` from "Update to <version>", offered when a machine Fleet made runs an older FLUJO than this one; on or off as the machine's `update` control says) | `FleetMachineActionResult` | #1885, #1894 |
| `POST /api/fleet/machines/actions` | `FleetMachinesActionRequest` `{ machineIds, action }` with `update`, `wake`, `sleep` or `disconnect`, from "Choose several" | `FleetMachinesActionResult`: one line for each machine, with `problem` where it could not be told. The answer comes as soon as they are told and each goes on at its own pace; `told` of a machine in `GET /api/fleet` says how far it is. `disconnect` is done when it answers | #1972 |
| `POST /api/fleet/machines/copy` | `FleetMachinesCopyRequest`: `machineIds` and what the row below takes, from "Copy to them" under "Choose several" | one line of JSON for each machine (`FleetMachineCopied`: its `result`, or the `problem` why nothing could be sent), each as soon as that machine is done | #1887 |
| `POST /api/fleet/machines/[machineId]/copy` | `FleetCopyRequest` | `FleetCopyResult`, always 200: when some items did not arrive it carries `problem` (`COPY_PARTIAL`) and each item says why | #1887 |
| `POST /api/fleet/machines/[machineId]/remove` | `FleetRemoveRequest` `{kind: model \| mcp-server \| flow, name}` (name or id), passed on to that machine's `POST /api/fleet/remove` (peer, `manage`) | `FleetRemoveResult` `{kind, id, name, usedBy[]}` | #1917 |
| `GET /api/fleet/machines/[machineId]/in-step` | | `FleetKeepInStepView`: what of this workspace is kept in step there, what waits, what was left alone and what failed | #1892 |
| `PATCH /api/fleet/machines/[machineId]/in-step` | `FleetKeepInStepChange` | `FleetKeepInStepView`; what is new goes over at once | #1892 |
| `GET /api/fleet/copyable-settings` | | `FleetCopyableSettings`: the storage keys of the allowed settings (`COPYABLE_SETTINGS`) that have a value in this workspace, which the picker offers under "Settings" | #1887 |
| `POST /api/fleet/machines/[machineId]/teams` | `FleetTeamStartRequest` ("Start a team" in a machine's details; needs `operate` held there) | 201 `FleetTeamStartResult`; the page selects the team on the map | #1890, #1894 |
| `GET /api/ultrateam/models?machineId=[&through=]` | | `{ models: UltrateamModelChoice[] }`: the AIs a team member can use on that machine (`through` asks it through the team's own machine) | #1889, #1894 |
| `GET /api/fleet/accounts` | | `FleetAccountsInfo` | #1886 |
| `POST /api/fleet/accounts` | `FleetAccountRequest` | `FleetAccountAnswer` | #1886 |
| `POST /api/fleet/accounts/[accountId]/check` | `{}` | `FleetAccountAnswer` | #1886 |
| `DELETE /api/fleet/accounts/[accountId]` | `{}` | `{ ok: true }` | #1886 |
| `GET /api/fleet/accounts/modal-profile` | | `FleetModalProfileOffer` | #1886 |
| `POST /api/fleet/accounts/modal-profile` | `{}` | `FleetAccountAnswer` | #1886 |
| `PATCH /api/ultrateam/[teamId]?workspace=` | `{ action: pause \| resume \| stop }` | `{ team }` (teams on this machine) | existing |
| `PATCH /api/fleet/machines/[machineId]/teams/[teamId]?teamWorkspace=` | `FleetTeamChangeRequest` (`message`, `add-task`, `change-task`, `pause`, `resume`, `stop`, `stop-member` and the member changes) | `{ team }` (teams on another machine) | #1890, #1894 |
| `GET /api/fleet/machines/[machineId]/teams/[teamId]/events?teamWorkspace=` | | `UltrateamEventsPage` of a team on another machine | #1894 |
| `POST /api/factory-observatory/fleets` | `{ fleet, kind: pause \| resume, why }` (`why` is required for pause) | 202 `{ fleet, request }`: FACTORY takes the request on its next turn; there is no stop | existing |

The agent tools use `POST /api/fleet/swarms/[swarmId]/action`
(`FleetSwarmActionRequest` → `FleetSwarmActionResult`, a team or FACTORY fleet
on any machine); the page calls the team and FACTORY routes above directly.

### The page Machines (#1888, #1894, #2026)
- `src/app/fleet/page.tsx` renders `src/frontend/components/Fleet`, built from
  the shared parts in `src/frontend/components/ui`. Its words live in the
  catalogs `machines.ts`, `fleet.ts`, `fleetProblems.ts`, `fleetReach.ts`,
  `fleetInStep.ts`, `fleetIntroductions.ts` and `ultrateam.ts` (7 languages). Why
  a control is off, cost notes and team roles come as codes (`reason`, `notes`,
  `role`) and are worded there too.
- `page/MachinesPage.tsx` holds the list, the map and what is open. The address
  names all of it (`page/useMachinesAddress.ts`), so a link leads to a machine, a
  team or a way to add one, and Back works. `page/useMachines.ts` puts the
  machines together: what the server said last shows at once with its time
  ("As of 10:42"), and what a machine says now replaces it in place.
- What a row says is a pure function (`page/machineWords.ts`, `page/teamWords.ts`),
  so the list, the map and the details use the same words. `page/machineOrder.ts`
  sorts, searches and groups: machines, teams at work, finished teams (when asked
  for), agents of other programs.
- The map (`map/`) is a React Flow graph whose places are links with the words of
  the list. `layout.ts` puts this computer in the middle, the others around it
  and teams beside their machine. `map/names.ts` finds room for the names, cuts
  the longest and says whether all of them fit. `map/litLinks.ts` follows the events the server
  records: a call out (`toMachineId`) lights the line from this machine to the
  other, a call in (`machineId`) the same line, an introduction the way through
  here. Names keep their size however far away the map is; with reduced motion
  nothing moves.
- A rented machine being made stands in the list and on the map before it has a
  fleet id (`creations.ts`, id `creation:<creationId>`), with its step and the
  setup steps in its details. When it joins, its details open in its place; one
  that failed stays for 30 minutes with its problem.
- With one computer only, the page shows it and one button: "Add a machine"
  (`sheets/AddSheet.tsx`) with inviting, pasting, renting, and from the "…" menu
  connecting an agent of another program.
- An invite without an address (`sheets/InvitePart.tsx`) shows "This link does not
  find this computer yet" instead of waiting, with "In the home network" and
  "Other ways: Tailscale or a tunnel" (This computer's details, scrolled to
  "How other machines reach this computer"). Pasting an invite without an address
  explains what to do on the other computer; a failed check has "Try again".
- A machine's details (`page/MachineDetails.tsx`) have "What it may do here"
  (`page/MayDo.tsx`, one switch and one plain sentence per scope, saved by
  itself), "How this computer reaches it" (`MachineAddresses.tsx` from
  `FleetMachineView.routes`), "Start a team" (`sheets/StartTeamSheet.tsx`;
  `teamForm.ts` checks one lead, at least one builder, one reviewer and one-word
  names the board does not use, as the team's machine does) and, for a machine
  FLUJO made on an older version, "Update to <version>" (the one update button:
  it follows the machine's `update` control, which also says why it is off).
  "Copy to it" needs "Change settings" held on that machine, since every copy
  needs it; "Copy logins" is needed on top to send keys and logins.
- Nothing asks "are you sure" where it can be undone: disconnecting a machine and
  stopping a team wait for the ten seconds of "Undo" (`page/useUnlessUndone.ts`;
  a team pauses meanwhile), and leaving the page does what was asked at once. A
  disconnected machine stays under "Recently deleted" for 30 days and connects again
  without an invitation, unless the other side has cut the connection itself. Only
  deleting a rented machine asks, because nothing brings it back. A cloud account
  can be removed while machines use it; connecting it again gives them back.
- The cloud form (`sheets/CloudPart.tsx`) asks a RunPod machine where its data
  sleeps only when a size with a GPU is offered (own disk only for GPU sizes,
  `sheets/runpodStorage.ts`), and then shows each size's sleeping cost for the
  storage chosen. RunPod offers CPU sizes only today (`runpodAdapter.sizes()`,
  which the page tests' fixture must match), so the form says the data sleeps on
  a network volume and what that needs. It stops following a creation once
  reading it shows it failed, and shows a failed read of sizes or creations with
  "Try again" (the page shows the same above the list). The idle minutes field
  keeps what is typed and settles it when left.
- Problems in the person's language (`problemWords.ts`): the server writes in
  English. In English the page shows the server's own words; in every other
  language it shows the plain message and next step for the problem's `code`,
  and the server's words move behind "Show details". Creation steps show a
  plain line for the step they are on, with the server's line behind "Show
  details"; lines of "What happened" are written per event kind.
- A team opens beside the list with its board first (`Ultrateam/UltrateamTeamView.tsx`),
  the same view a chat shows. A team on another machine is read, paused, resumed
  and stopped through that machine. A FACTORY team (`teams/FactoryTeam.tsx`) is
  changed through FACTORY's operator; one on another machine is only shown, its
  controls stay on that machine.
- A Fleet model's answer in a chat shows the tool steps the other machine took
  and "Open on <machine>"; when it had no tools at all the chat says why once and
  leads to that machine, whose details say how it is updated. When the run there waits for a tool
  approval, the chat asks for it; while that machine cannot be reached, the chat says
  so and waits; when the run was stopped or paused there, the chat stops with the
  reason and offers to go on.
- "Use here…" in a machine's details lists what it shares
  (`GET /api/fleet/directory`), with the reason when it shares nothing (asleep,
  a scope not granted, "Other programs may use your AI models directly" off there). "What it has"
  (`page/WhatItHas.tsx`) shows its AI models, agents, agents with memory, apps,
  chats and meetings. A chat, agent, agent with memory or meeting there opens
  that machine at its page (`/chat?conversation=<id>`, `/flows?flow=<id>`,
  `/personas/<id>`, `/meetings?meeting=<id>`, which leads to the chat of the
  meeting and which older FLUJOs know as well) through
  `POST /api/fleet/machines/[machineId]/open`, while "Open" is allowed for
  it. "New meeting" (#1912) opens `/meetings?new=1` there the same way: that
  machine's own panel of a new meeting, with everything that is on it. Without the
  right to open that machine the part says how to allow it. "n older ones" at the
  end of the chats or meetings opens the page there that has them all. When the
  person comes back after opening something, the list is read again (`?wake=0`);
  while the machine sleeps, it stays as it was. If a new read fails, the last
  list stays but says when it was last checked and that it may be out of date;
  FLUJO keeps trying by itself.
- Copying asks first when keys, passwords or sign-ins would travel and names
  each one; "Copy without them" leaves sign-ins here. Each item answers on its
  own. Antigravity sign-ins never travel: the picker offers "Open … to sign
  in" instead, and a refused sign-in (`LOGIN_NOT_COPYABLE`) gets the same
  button, which opens that machine at `/models`.
- `node scripts/fleet-ui-screens.mjs --base <url> --out <folder>` photographs
  every state of the page on a throwaway FLUJO, with each fleet route answered
  from `__tests__/fixtures/fleet/`.
- `node scripts/fleet-ui-real.mjs --out <folder>` (after a production build)
  starts two throwaway FLUJOs, connects them through the page in a real browser
  and photographs the result on a desktop and a phone.
  `node scripts/fleet-meetings-real.mjs` does the same for meetings: one
  started on the other machine from the page Machines, and one here with an agent
  of the other machine.
  `node scripts/fleet-two-machines.mjs --keep` leaves its connected pair running
  until Ctrl+C.
