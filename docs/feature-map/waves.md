# Waves

Routes: `/automation/waves`, `/waves` (both show the very same screen; the navigation links to the first and treats the second as the same entry)

Waves is a read-only picture of the user's automations. The "Day" view shows what is planned for a chosen day: triggers that are always listening, scheduled rhythms, and a day timeline. The "Playground" view draws how flows and triggers connect, so a user can follow one chain ("wave") from its starting trigger through every flow it sets off. A third view, "FACTORY", shows a FACTORY swarm when one is set up. Nothing about automations can be edited here; changes are made on the Automations page. The one exception is a FACTORY swarm fleet, which its owner can change on its card when FLUJO holds the fleet's control token.

## Sub-features

- `waves-day`: the "Day" view (the default) with "Today", "Previous day", "Next day", a month calendar, "Always listening", "Scheduled rhythms" and the "Day timeline".
- `waves-day-jump`: choosing an item in the day view switches to the Playground with that wave selected.
- `waves-playground`: the "Playground" map with "Simple" and "Expert" detail, counts of flows and connections, and a warning chip for unlinked event triggers.
- `waves-package-filter`: the "All packages" chip ("Filter packages" tooltip) narrows the map to chosen packages.
- `waves-factory`: the "FACTORY" view, a read-only list of FACTORY swarm cells and tasks with its own "Refresh" button. It starts with "Chat teams": every Ultrateam of the workspace (see `talk-ultrateam`) with its goal, status, members ("<name> · <role> · <state>"), how many tasks are in each column, "Open team" (the whole team in a dialog, see `talk-ultrateam`) and "Open chat"; live while a team works; a list that cannot be read shows "The chat teams could not be read: …". Then "Swarm fleets": one card per FACTORY cloud-lite fleet (`FACTORY_FLEETS_URL`/`FACTORY_FLEETS_TOKEN`) with its state ("Working", "Resting: machines off until new work comes in", "Not reporting…"), a row per machine ("m0 on"/"m0 off") with its agents ("m0-a1 · builder · working · velita-1"), the board columns with counts ("Accepted (552)"), the latest messages and the operator's notes. With the fleet's control token each card also has "Pause" (asks "Why pause? (shown while paused)") or "Resume", "Machines" with "Set size", "Reasoning effort", "Models" ("From the list policy/velita-swarm: …" with "Edit the list"), "Goal" with "Edit", "Work queue" (draggable issues, "Put first", "Save order", "Hold new work"/"Take new work", "…give it the label swarm."), per board task "Open #412", "Cancel", "Retry with a fresh team", and "Start m1 again" next to a failing machine; each change shows "<what>: filed, the operator takes it within about a minute", then "<what>: done" or "did not work"/"refused" with the operator's words. Without it: "Read only: this FLUJO has no control token for these fleets." Below the fleets, "Fleet connection" (also in Settings → "Running and limits" → "Helpers from outside") sets the address, the viewer and control tokens, who changes are made in the name of, and per fleet its model list and repository (see `docs/features/factory-wave-observatory.md`). The view is offered when FLUJO has the FACTORY observatory settings or the fleet settings, or the workspace has a chat team; without the settings only "Chat teams" shows.
- `waves-paused-badge`: a "Scheduler paused" badge when all triggers are paused on the Automations page.

## How to get to it (user POV)

- From any page in the More group (Automations, Meetings, Settings), choose the `Experimental` section tab, then `Waves` in that menu (`data-tour="nav-waves"`).
- On a window 1199 px wide or narrower, choose "Open navigation menu", then `Waves` under the "Experimental" heading.
- Open `http://127.0.0.1:<port>/automation/waves` or `http://127.0.0.1:<port>/waves` directly.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A fresh instance has no triggers, so the Day view has nothing scheduled, and the Playground shows only the built-in "FLUJO" agent ("1 flow", "0 connections", started "Used manually"). For a real picture, add a scheduled trigger first (see the Automations entry).

- **Open the page**: `node scripts/flujo-drive.mjs open /automation/waves` → heading "Waves", the Day view.
- **Switch to the map**: `node scripts/flujo-drive.mjs click /automation/waves --role button --name "Playground" --then-shot waves-playground.png` → the Playground with "Simple" and "Expert" buttons and flow and connection counts.
- **Show more detail**: use `steps`: click button "Playground", click button "Expert", then shot.
- **Check the FACTORY view** (needs a FLUJO started with the FACTORY observatory settings: an address on 127.0.0.1, a token and an ID; the release sweep skips it): `node scripts/flujo-drive.mjs click /automation/waves --role button --name "FACTORY swarm" --then-aria waves-factory.aria.txt` → the FACTORY cells and tasks. On a normal instance there is no "FACTORY swarm" button until a chat has a team (then the view shows only "Chat teams"; `npm run journey:team` checks that).
- **Change a swarm fleet** (needs a FACTORY checkout with the control door, flujo-app/FACTORY#161; the release sweep skips it): `node scripts/factory-fleet-fixture.mjs <FACTORY checkout> <temp folder> 4391` runs FACTORY's real fleet operator and fleet view server for a fleet "velita-a" on a stand-in cloud (nothing leaves the machine; its operator takes requests every 4 seconds). On the FLUJO from `launch`: Settings → "Running and limits" → "Helpers from outside" → "Fleet connection": address `http://127.0.0.1:4391/v1/fleets`, the tokens from `<temp folder>/viewer.token` and `control.token`, "Save" → "Saved". Then `/automation/waves` → "FACTORY swarm" → region "Swarm fleet: velita-a": "Pause", a reason, "Pause" → "Pause: filed, the operator takes it within about a minute", then "Pause: done" and "Paused by <name> since …: <reason>"; "Resume" → "Resume: done"; "Machines" 3, "Set size" → "New size: 3: done"; "Edit" the goal, "Save" → the new goal with "set by <name>"; in "Work queue" drag #7 above #412, "Save order" → "New order: done" and #7 first; on task velita-412 "Cancel" → "Cancel velita-412: done · velita-412 cancelled…".
- **Proof**: an ARIA snapshot and a screenshot of the Day view and of the Playground.

## Gotchas

- The browser remembers the last view, but each flujo-drive command starts a fresh browser, so the page always opens on "Day". A real user may land on "Playground" instead.
- Clicks match names loosely and take the first match: `--name "Day"` also matches "Previous day" and "Next day". The "Day" view button comes first on the page, so it works, but do not rely on it for the arrows; use their full names.
- The map reads itself again when something on it changes; on a slow machine the first load shows "Loading your calendar…" or "Building your automation map…". Wait for text before taking proof.
- On a FLUJO behind its owner's sign-in proxy (`FLUJO_OWNER_GATE_TOKEN`, see `docs/features/factory-wave-observatory.md`) the Day, Playground, and FACTORY views work through the gate; if a view still cannot be reached because a direct loopback request or the sign-in gate is required, Waves shows a clear message instead of an error.
- "FACTORY" only works when the FLUJO server was started with the FACTORY observatory settings (an address on 127.0.0.1, a token and an ID). Without them the "FACTORY swarm" button is hidden and a view saved as FACTORY opens on "Day"; that is expected, not a failure. With them but FACTORY unreachable, the button stays and the view shows "FACTORY is unavailable."
- On narrow screens the month calendar is behind a "Choose date" button.
