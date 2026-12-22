# Fleet

Routes: `/fleet`

Fleet shows every FLUJO this one can reach: this computer in the middle of a space map, linked computers and servers on the inner rings, Docker, Modal, RunPod and Fly.io machines further out, and the swarms (Ultrateams and FACTORY fleets) running on them as small constellations of agents. Calls between machines light up as pulses. The user adds a machine in about a minute (invite it, paste another FLUJO's link, or start one in the cloud), then opens, wakes, sleeps, resizes, copies to or removes it from its panel. A list beside the map names the same machines, swarms and agents, so everything on the map can also be reached with a keyboard or a screen reader.

## Sub-features

- `fleet-empty-state`: with nothing linked, the page opens on "Your FLUJO, everywhere." and three choices: "Invite to this FLUJO", "Link another FLUJO", "Start a cloud FLUJO".
- `fleet-map`: the "Fleet map" canvas. Drag to move, scroll or pinch to zoom, "Zoom in", "Zoom out" and "Show everything" buttons, a minimap to jump around, click to select, double-click to zoom into a machine. Sleeping machines are dimmed with a moon, failing ones have a red halo, working agents glow. Motion stops when the tab is hidden or the system asks for reduced motion.
- `fleet-list`: the "Machines, swarms and agents" list beside the map: one button per machine (with its state as description, and "introduced by …" for a machine another FLUJO introduced), per swarm and per agent, plus "Show agents"/"Hide agents" toggles.
- `fleet-machine-panel`: a machine's panel: rename, kind, state and route, its problem in plain words with the provider's own words under "Show details", and every control ("Open …", "Wake up", "Put to sleep", "Restart", "Copy to it", "Change size", "Power", "Start a team", "Unlink", "Delete", and "Update to <version>" for a machine Fleet made on an older FLUJO). A control that is off says why, in the person's language, in a tooltip and in its description. Below: version, last seen, cost, what this FLUJO may do there, "Introduced by" (the FLUJO that linked it with this one, with what that means), the four words, "What … may do here" with "Change" (one plain sentence per permission), "How this FLUJO reaches it" (each address with "Works", "Another machine answers here", "Didn’t answer" or "Not tried yet", and "Used last"), and what the machine has (models, agents, tool servers, chats, Personas). "Use here…" opens what it shares with this FLUJO, one "Use … here" button per model, agent and tool server, and says why when it shares nothing.
- `fleet-swarm-panel`: a swarm's panel: its members with role, model and current task, the task board numbers, "Pause"/"Resume", "Stop" and "Open team" (the team view here, "Open on …" for a team on another machine). A FACTORY fleet on another machine shows no controls: "Pause and resume this swarm on …".
- `fleet-building`: a cloud machine being made shows on the map and in the list with "Being built · <step>"; its panel lists the setup steps.
- `fleet-invite`: "Add a machine" → "Invite to this FLUJO": a one-time "Invite link" with "Copy link", the four words the other screen must show, the address it carries, and a countdown. Without an address it says "This link can’t find this FLUJO yet" with "Let FLUJOs on my network reach this one" (and what Windows may ask about the firewall) and "Other ways: Tailscale or a tunnel"; when the home network is on but this computer has no address there, it says so and offers only the other ways. A home-network link says to let FLUJO through the firewall if the other FLUJO can’t reach this one.
- `fleet-link`: "Link another FLUJO": paste a link (or press "Paste"), compare the four words, name it, link. A burst and "… joined your fleet!" follow.
- `fleet-cloud`: "Start a cloud FLUJO": pick Docker, Modal, RunPod or Fly.io, link the account in place if needed, choose name, region, size (with the provider's cost hints), and power (worded for that provider, including what happens while this computer is off), optionally copy models and logins, then follow each setup step live. RunPod says its data sleeps on a network volume (it offers CPU sizes only); with a size that has a GPU it asks where the data sleeps.
- `fleet-accounts`: "Cloud accounts": linked provider accounts with who they belong to, balance and last check; "Check again", "Remove", "Link an account"; the Modal login found on this computer can be used with one click. A refused key shows the provider's own words.
- `fleet-copy`: "Copy to it": pick models, agents, tool servers and logins (with or without keys). With keys, "Send keys and passwords to …?" names what would travel, with "Yes, send them" and "Copy without them". Each item answers on its own; an Antigravity sign-in offers "Open … to sign in".
- `fleet-activity`: "Recent activity": the newest fleet events, with a live dot while the page is connected.
- `fleet-introductions`: This FLUJO's panel has "Introduce my machines to each other" (on by default): machines this FLUJO may change settings on get linked with each other by themselves, so every machine lists the whole fleet, and a name given here becomes the machine's own name.
- `fleet-from-factory`: Waves → FACTORY shows "Open Fleet".

## How to get to it (user POV)

- Choose `Fleet` in the top navigation (`data-tour="nav-fleet"`), next to Talk.
- On a window 1199 px wide or narrower, choose "Open navigation menu", then `Fleet`.
- From Waves, open the FACTORY panel and choose "Open Fleet".
- Open `http://127.0.0.1:<port>/fleet` directly.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A fresh instance has no linked machines, so it shows the empty start.

- **Open the page**: `node scripts/flujo-drive.mjs open /fleet` → heading "Fleet".
- **See the empty start**: `node scripts/flujo-drive.mjs steps /fleet --file docs/feature-map/steps/fleet-empty-state.json` → "Your FLUJO, everywhere." with the three choices and the list beside the map.
- **Make an invite**: `node scripts/flujo-drive.mjs steps /fleet --file docs/feature-map/steps/fleet-invite.json` → dialog "Add a machine" with the invite link, the four words and "Waiting for the other FLUJO…".
- **Link a second FLUJO** (needs a second throwaway instance): a fresh instance has no address another FLUJO can call, so first, on the second instance, open its panel ("This FLUJO" in the list) and switch on "Let FLUJOs on my network reach this one" (or start it with `FLUJO_FLEET_PUBLIC_URL=http://127.0.0.1:<port>`, as `scripts/fleet-ui-real.mjs` does); the invite dialog offers the same switch when its link has no address. Then on the second instance make an invite and copy it; on this one choose "Add a machine", "Link another FLUJO", paste it, check that both screens show the same four words and choose "Yes, they match: link" → "… joined your fleet!", then the machine on the map and in the list.
- **Open a machine's panel** (needs a linked machine): `node scripts/flujo-drive.mjs click /fleet --role button --name "<machine name>"` → its panel with its controls.
- **Start a Docker FLUJO** (needs Docker running on this computer): "Add a machine" → "Start a cloud FLUJO" → radio "Docker" → "Check Docker" → start, then watch the setup steps until "… joined your fleet!".
- **Every state with recorded answers** (needs a throwaway instance on `<port>`): `node scripts/fleet-ui-screens.mjs --base http://127.0.0.1:<port> --out <folder>` → screenshots of the empty start, the full map on desktop and phone, a machine with a problem, a swarm, each add-a-machine step and a refused account, from the recorded answers in `__tests__/fixtures/fleet/`.
- **Two real FLUJOs linked through the page** (after `npm run build`): `node scripts/fleet-ui-real.mjs --out <folder>` → screenshots on a desktop and a phone of the empty start, the invite and link dialogs, the map with B, B's panel, B opened from A, "Use here", a copy, a team started on B with B's AIs (a free local stand-in AI) and stopped again, the accounts dialog and the activity list. It never uses the Modal login it finds.
- **A model of another machine used here** (after `npm run build`; uses a real Claude Haiku and Codex model, seeded still encrypted from a FLUJO data folder of this computer): `node scripts/fleet-use-model-real.mjs --seed-from <data folder> --claude <model id> --codex <model id> --proof-dir <folder>` → the card Test passes on A for both models; B reads a marker file with its own filesystem tool for a Quick Chat on A and sees only `/v1/responses` calls; A's model list shows "<model> · machine B", A's chat shows B's tool steps named "<server> · machine B" (also when opened) and "Open on machine B", and its header the tokens B used; a flow with a tool server only A has reads A's marker through B's model; with "Require tool approvals" on, B's tool step asks in A's chat; Stop on A while B waits for A stops B's run; B keeps the conversation and a second turn continues it; a B started from an older published FLUJO says it needs an update for tools. A Codex login refreshed meanwhile goes back to `~/.codex/auth.json`.
- **Machines introduced to each other** (after `npm run build`): `node scripts/fleet-mesh-real.mjs --proof-dir <folder>` → three throwaway FLUJOs; A links B and C, then B lists C and C lists B "introduced by Main PC", names given on A show on B and C, unlinking C on A removes it from B, with screenshots of C's panel on B and of the switch on A.
- **Proof**: a screenshot and an ARIA snapshot of the page, named after the sub-feature.

## Gotchas

- The map is a drawing. Drive it through the list "Machines, swarms and agents", which has the same names; a click there selects and flies to the same thing.
- An invite link works once and for 15 minutes; "New link" makes another.
- The four words must match on both screens. If they differ, someone else's link was pasted: unlink right away.
- Fleet routes belong to the owner. With owner sign-in on and the page opened by someone else, every write is refused.
- A cloud FLUJO keeps being made when the dialog is closed; it shows up on the map when it is ready.
- Without the fleet routes (an older FLUJO) the page says "FLUJO couldn’t load your fleet." with a Try again button.
- A Fleet model talks to its machine over `/v1/responses` only. A machine on a FLUJO before the version in `FLEET_CALLER_TOOLS_SINCE` cannot run the chat's tools: the chat says it needs an update instead of answering without them. FLUJO 3.51.1 runs a plain model with the chat's tools (the card Test passes) and the chat says once that it answered without that machine's own tools; `node scripts/fleet-use-model-real.mjs --only-older` checks this alone.
