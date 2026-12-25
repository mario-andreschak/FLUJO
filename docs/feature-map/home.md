# Home (setup dashboard)

Routes: `/`

The start page walks a new user through three steps in order: connect an AI, create an agent, and talk to it. Each step is a card that shows its status (for example "Required", "Saved", "After AI setup", "FLUJO agent included", "1 created", "Started") and a button for the next action. The page also shows a notice about protecting saved credentials with a private password, tickets that agents left for the user, an optional "Apps are optional" card, a button to replay the setup guide, and a short "Are you happy with FLUJO?" feedback box.

## Sub-features

- `home-setup-steps`: the "Getting started" area with three cards: "Connect your AI", "Create an agent", "Talk to your agent". Later cards stay greyed out until the earlier step is done.
- `home-connect-ai`: step 1 button. "Connect AI" when no model is saved (opens AI models with "Add an AI"), "Test model" once a model is saved, "Open AI models" when the saved models could not be checked.
- `home-create-agent`: step 2 button. "Connect AI first" (disabled) until a model exists, then "New agent", then "Create another".
- `home-talk`: step 3 button. "Finish AI setup first" or "Create an agent first" (disabled), then "Start talking" (opens Chats).
- `home-dismiss-card`: close buttons on each card, for example "Dismiss Connect your AI card" and "Dismiss connected apps notice". Dismissals are saved.
- `home-connected-apps-card`: "Apps are optional" card with an "Apps" link to `/mcp`.
- `home-tickets`: "Tickets for you" section with "See all (N)". Hidden when there are no tickets. FLUJO files one itself when a file with saved values (`${kv:...}`) was damaged; the ticket says where the damaged file is kept. Tickets FLUJO files itself, their labels and the search follow the chosen language. Opening `/?tickets=<label>` (for example from an automation run's "See the ticket on Home") opens the full list filtered to that label.
- `home-password-notice`: notice that links to "Settings" to add a private password for stored credentials. While no password is set it is only a hint: "Close" hides it for good in this browser.
- `home-new-version`: one line when there is a newer FLUJO: "FLUJO 3.52.0 is there." with "What is new" (opens in place, or on GitHub when the versions say nothing to people), "Renew now" and "Later" (quiet for a week or until the next version). The first time it also says that FLUJO looks once a day, with "Turn off". While it renews the line says what happens and offers "Stop"; with a full disk it starts the new version only once everything is saved, and says what waits; if that failed, why, and "Try again" repeats the same. The start page of the new chat shows the same line.
- `home-setup-guide`: "Open setup guide" replays the guided tour.
- `home-feedback`: "Are you happy with FLUJO?" with "Yes" / "Not really", an optional text box and "Send".
- `home-usage-signal`: on a new FLUJO one line says that FLUJO counts once a day how many people use it, what it never sends, and that nothing has been sent yet, with "Fine" and "Do not count me". It shows once; nothing is sent before it was shown.
- `home-landscape`: the landscape is drawn around the start page by default. Settings → Appearance can turn it off or show it around every page.

## How to get to it (user POV)

- Open `http://127.0.0.1:<port>/`.
- Choose "FLUJO" at the top of the left column (accessible name "FLUJO: start").

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill (`launch`); no model or agent configured yet.

- **Close the first-run tour**: on a fresh instance the guided tour opens by itself on `/`. `node scripts/flujo-drive.mjs click / --role button --name "Close tour"` → tour closes and is marked done, so it no longer auto-starts.
- **Read the steps**: `node scripts/flujo-drive.mjs text /` → "Set up once. Then just use it.", the three step cards, step 1 marked "Required".
- **Start AI setup**: `node scripts/flujo-drive.mjs click / --role link --name "Connect AI" --then-shot home-connect-ai.png` → AI models opens with the page "Add an AI".
- **Replay the guide**: `node scripts/flujo-drive.mjs click / --role button --name "Open setup guide" --then-shot home-tour.png` → the tour's first step appears.
- **Proof**: an ARIA snapshot and a screenshot of `/` showing the three step cards and their status chips.

## Gotchas

- The tour auto-starts on `/` until it is closed or finished once; its overlay sits on top of the page and can catch clicks.
- The tour opens a step's page only when it moves to that step. Following a highlighted button to another page (for example "Connect AI") ends the tour like "Skip tour" instead of sending you back.
- On a fresh instance step 2 says "FLUJO agent included" and still offers "New agent": only agents the person made count as "created". The built-in "FLUJO" agent takes the first AI you connect (unless you chose another for it), so "Start talking" works right after step 1.
- Step 1 says "Saved", not "tested". Saving a model does not prove it works; use "Test model" on AI models.
- When all three steps are done (a saved AI, an own agent, a chat), the steps go away and the page asks "What do you want to do?" with "Start talking". Replaying the guide shows the steps while it runs.
- Dismissing a card is saved in settings and survives reloads. Replaying the tour can bring the setup cards back.
- Never press "Send" in the feedback box during a run: it forwards the feedback to the hosted FLUJO registry.
- A throwaway instance never looks for newer versions (`NO_UPDATE_NOTIFIER`), so `home-new-version` does not show there. To see it, start FLUJO without that variable, or answer `/api/update` yourself in the browser.
- The step 1 link is a link (role `link`), not a button. The "Create an agent" button carries `data-tour="dashboard-create-flow"`; the step 1 button carries `data-tour="manage-ai-setup"`.
