# Meetings

Routes: `/meetings` (add ?meeting= and a meeting ID to open one meeting directly, or ?new=1 to open the setup of a new one)

Meetings ("Agent Meetings") put several agents in one room to discuss a question in rounds. The user names the meeting, writes an opening brief, picks at least two participants (Personas, Agents, models, or models and agents of other machines), chooses how the talk is run (open room, a host who opens and closes, or an active moderator), and starts it. While it runs, the user watches the conversation, messages the room, saves private notes or proposes a motion. Afterwards the user can continue the same meeting, start a follow-up, or download a meeting log. The page is marked "Experimental".

## Sub-features

- `meetings-list`: "Recent meetings" with one card per meeting; an empty page shows "Put your best agents in one room".
- `meetings-wizard`: "New meeting" opens "Set up a meeting" with four steps: "Topic", "Participants", "Facilitation", "Review".
- `meetings-participants`: "What are you adding?" choice between "A Persona" (default, "Recommended"), "An agent", "AI models" and "Other machines"; at least two are needed.
- `meetings-remote`: "Other machines" lists the linked machines with their state and what they share, says that a choice adds it to the AI models, and says for a machine that cannot be asked what to do. Below it are the agents of other programs, each as a whole or by skill, with "Connect an agent of another program", which leads to the page Machines (`fleet-outside-agents`). An answer of another machine has "Open on <machine>" under it in the "Conversation"; a participant that failed shows its reason there.
- `meetings-team`: "Start an AI team" asks for a goal and starts a team for the meeting; its card shows its state with pause, stop and "Open", and its result.
- `meetings-second-opinion`: second opinions asked in chats stay out of "Recent meetings"; the switch "Show second opinions from chats (…)", there when a chat has any, adds them, marked "Second opinion" (see `talk-second-opinion`).
- `meetings-facilitation`: "Open room", "Host opens & closes", "Actively facilitated" (with "Choose the moderator"), plus "Discussion rounds", "Agents at once", "Finish vote" and "If one agent fails".
- `meetings-run`: "Create & start meeting" creates and starts at once; the meeting page shows status, "Live updates", phases and the "Conversation".
- `meetings-controls`: "Message the room" box with "Private note", "Propose motion" (dialog "Propose a motion") and send buttons; "Stop meeting" asks "Stop this meeting?".
- `meetings-after`: "Continue meeting", "Create follow-up" and "Create meeting log" (downloads a Markdown file); "All meetings" goes back to the list.
- `meetings-from-persona`: "Start a meeting" in "More for <name>" of an agent with memory opens the wizard with that agent already added.

## How to get to it (user POV)

- From any page in the More group, choose the `Meetings` section tab (`data-tour="nav-meetings"`). It is not behind the experimental switch.
- On a window 1199 px wide or narrower, choose "Open navigation menu", then `Meetings` under the "More" heading.
- On the page of an agent with memory: "More for <name>" → "Start a meeting".
- For a meeting on another machine: choose the machine on the page `Machines`, then "Meetings (n)" under "What it has" and "New meeting" (see `fleet-meetings`).
- Open `http://127.0.0.1:<port>/meetings` directly, `/meetings?meeting=<id>` for one meeting, or `/meetings?new=1` for the setup of a new one.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A fresh instance has only the built-in "FLUJO" agent, so the wizard cannot get past "Participants", which needs at least two. To run a real meeting you need a working model and at least two flows (or Personas).

- **See the empty page**: `node scripts/flujo-drive.mjs text /meetings` → "Agent Meetings", "Put your best agents in one room" and "New meeting".
- **Open the wizard**: `node scripts/flujo-drive.mjs click /meetings --role button --name "New meeting" --then-aria meeting-wizard.aria.txt` → "Set up a meeting" on the "Topic" step with "Meeting name" and "Opening brief".
- **Fill the topic and reach Participants**: use `steps`: click button "New meeting", fill label "Meeting name" (3+ characters), fill label "Opening brief" (10+ characters), click button "Next", then aria → "Who belongs in the room?".
- **Pick agents and start** (needs two agents and a model): continue the same `steps` file: click radio "An agent", choose two agent cards, click button "Next" twice, click button "Create & start meeting", expect-text "Conversation".
- **See where remote participants come from**: `steps` on `/meetings`: click button "New meeting", fill "Meeting name" with `Remote guests`, fill "Opening brief" with `Compare two ways to store the data.`, click button "Next", click radio "Other machines", expect-text "No other machine is connected yet.", expect-text "Connect an outside agent".
- **Proof**: an ARIA snapshot and a screenshot of the running or finished meeting page.

## Gotchas

- Choosing "Other machines" asks every linked machine first, which can take a while when one is away. Each machine shows as soon as all answers are in; the outside agents do not wait for them.
- A model or agent that is already in the model list shows once, with "In your models as …".

- "Next" stays disabled until the step is valid: name of 3+ characters and a brief of 10+ characters; two or more participants with unique names; a moderator when the format needs one.
- The wizard starts on "A Persona". With no Personas it shows "Create a Persona before adding one to the room."; switch to "An agent" for a plain test.
- "Create & start meeting" starts the agents right away and spends model tokens. There is no separate save-as-draft step.
- "Create meeting log" downloads a file; it is not needed as proof.
- A running meeting updates live; wait for text such as "The meeting reached a conclusion" before the final screenshot.
