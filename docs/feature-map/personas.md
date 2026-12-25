# Personas (agents with memory)

Routes: `/personas`, `/personas/[personaId]`

A Persona is an agent with memory: a long-lived AI teammate made from a Role. It remembers what matters, keeps a list of tasks and can be given a goal that it works on by itself, also after a restart, while FLUJO is running. The list ("Persona desks") shows each one with what it does now, what needs the user and what is next. Its own page has five parts: "Overview", "Setup", "Memory", "Tasks" and "History". Everything on that page saves by itself, and what is removed can be brought back.

## Sub-features

- `personas-gallery`: heading "Persona desks" with one card per Persona and the buttons "Open desk", "Talk" and "Assign"; "Refresh" and "Load more". "Recently deleted" lists deleted ones with "Bring back".
- `personas-create`: "Create Persona" opens the "Create a Persona" wizard with the steps "About", "Role", "Apps", "Supplemental behaviors" and "Review"; buttons "Next" (or "Skip"), "Back", "Save draft", "Cancel" and, at the end, "Create Persona".
- `personas-drafts`: "Saved Persona drafts" above the gallery, each with "Resume" and "Discard draft".
- `personas-page`: the page of one agent: its name with "Agents" before it, "Saved" while and after something is saved ("Not everything is saved yet" while a text is kept that FLUJO did not store), the main button "Chat" (or "Turn on"), "More for <name>" with "Start a meeting", "Improve", "Save its setup as a file" and "Delete agent", and the tabs "Overview", "Setup", "Memory", "Tasks" and "History". A link from before the five tabs still opens the right part.
- `personas-overview`: what it is for, then "Needs you", "Goals", "Now", "Next", "Done lately", "Learned lately" and "What it can do". Work that asks something shows "Waits for your answer" with "Open chat" or "Open meeting". An agent that hangs shows "Get it going again".
- `personas-setup`: "About" (name, "What is it for?", picture, language, template), "How it works" ("Its steps"), "Abilities" with "Add ability", "Apps" with "Add app", "On its own" ("What it may learn", "When something new comes in while it works", "Is it there for work?") and, when there are any, suggestions for better ways of working. Removing an ability or an app, or changing its steps, offers "Undo", and so does refusing or using a suggestion.
- `personas-memory`: "Add a note", "Search the memory" and the groups "Have a look", "Always in mind", "Remembered" and "Forgotten". Any number of notes can be kept "Always in mind"; when they are very many, the agent knows how the rest begin and looks them up. "Have a look" holds what the agent wrote down itself: "Keep" or forget each one, or several at once; one that only resembles a confirmed note (another customer, another number) waits as its own, one with the same words is added to it; one nobody confirms moves to "Forgotten" after 7 days unless changed. Notes that say the opposite of each other show "Decide", which "Undo" takes back; a contradiction disappears once one of its two notes is gone. A click on a note corrects it and shows where it comes from and its "Earlier texts".
- `personas-memory-bring-back`: "Forgotten" at the end of "Memory" has "Bring back" on every note, and "Choose all" to bring back many at once.
- `personas-memory-by-itself`: the switch "Keep by itself what came up in several chats" under "Memory" holds for all agents with memory of the workspace and is off at first.
- `personas-tasks`: "Goals" with "Give it a goal", and the open tasks with "New task". A task has "Start", "Pause" or "Go on", and in "More for <task>" "Do it earlier", "Do it later", "Mark as done", "Stop" and "Delete"; a click on it opens its fields, which save by themselves. "Done and stopped" holds the rest. A task the person paused says "Paused" and is not under "Needs you".
- `personas-tasks-bring-back`: "More options" beside "Tasks" has "Recently deleted" with the deleted tasks and goals of this agent, each with "Restore".
- `personas-interrupted-work`: when a run on another machine was stopped or lost in the middle, the task or goal says "This work was interrupted. What it had already done is not certain." with "Go on" and "Start again", under "Needs you" on "Overview" and in "Tasks". Nothing starts again before one of them is chosen.
- `personas-goal`: a goal can be paused, stopped and, with "Undo" or "Go on", continued. "When it ends and how often it works" holds its limits (900 seconds between two times and 48 times a day at first).
- `personas-history`: "Chats" with this agent, and "What it did" with the filters "Kind", "Outcome" and "Since". "Details" on an entry opens what it was asked, its answer, what went wrong and what it was told to do, also years later; for something an earlier FLUJO removed it says so. While memory upkeep still reads a long chat, its entry says how far it is.
- `personas-versions`: "Versions" at the end of "Setup", and inside every task and goal, shows what was there before each change, until when and, with several people, who changed it. "Bring back" makes the earlier version count again; the present one is then in the list, and "Undo" returns to it.
- `personas-delete`: "Delete agent" deletes at once and shows "Bring back", which returns it with its memory, tasks and history for as long as "Recently deleted" keeps things. Its automations are paused until then, which the page says ("2 automations are paused until it is back."), and start again with it.

## How to get to it (user POV)

- On a wide window, choose "More" in the top navigation, then the "Experimental" tab in the row below, then "Personas" (`data-tour="nav-personas"`).
- On a window 1199 px wide or narrower, choose "Open navigation menu", then "Personas" under the "Experimental" heading.
- Open `http://127.0.0.1:<port>/personas`, or `/personas/<id>?area=tasks` to land on one part (`area` is one of `overview`, `setup`, `memory`, `tasks`, `history`). `section` leads further: `abilities`, `apps` or `suggestions` in the setup, `chats` in the history, a note id in the memory, a task id in the tasks. The old areas `behaviors`, `apps`, `conversations`, `improvements` and `settings` lead to their new places.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill with a working model under AI models, at least one Role (see roles.md).

- **Open the gallery**: `node scripts/flujo-drive.mjs open /personas` → heading "Persona desks"; on a fresh instance "No Personas yet".
- **Start the wizard**: `node scripts/flujo-drive.mjs click /personas --role button --name "Create Persona" --then-shot personas-wizard.png` → the "Create a Persona" dialog on step "About".
- **Create one**: use `steps /personas --file <steps.json>`: click button "Create Persona", fill label "Name", click button "Next", click the Role card (role `radio`, name = the Role's name), `expect-text` "The main agent and behaviors are configured", click "Next" through "Apps" and "Supplemental behaviors" (they read "Skip"), then click the last "Create Persona" → its page opens on "Overview".
- **Look at one part**: `node scripts/flujo-drive.mjs click /personas/<id> --role tab --name "Tasks" --then-aria personas-tasks.aria.txt` → "Goals" and "Tasks" with "New task".
- **Forget a note and bring it back** (needs the stand-in model and a Persona "Mia" made from a Role "Reader"): `node scripts/flujo-drive.mjs steps /personas --file docs/feature-map/steps/personas-memory-bring-back.json` → the note leaves "Remembered", stands under "Forgotten", and is remembered again after "Bring back".
- **Delete a task and bring it back** (needs the stand-in model and a Persona "Mia" made from a Role "Reader"): `node scripts/flujo-drive.mjs steps /personas --file docs/feature-map/steps/personas-task-bring-back.json` → "Read chapter one" leaves "Tasks", stands under "Recently deleted", and is a task again after "Restore".
- **Change what it is for and bring the earlier text back** (needs the stand-in model and a Persona "Mia" made from a Role "Reader"): `node scripts/flujo-drive.mjs steps /personas --file docs/feature-map/steps/personas-version-bring-back.json` → the earlier text stands under "Versions" and is in the field again after "Bring back".
- **Delete an agent and bring it back** (needs the stand-in model and a Persona "Mia" made from a Role "Reader"): `node scripts/flujo-drive.mjs steps /personas --file docs/feature-map/steps/personas-delete-bring-back.json` → "Mia is deleted", then the page of Mia again.
- **Proof**: an ARIA snapshot and a screenshot of the new Persona's page on "Overview".

## Gotchas

- On the "Role" step, "Next" stays disabled until the Role's setup check passes. Without a working model it shows "Finish setup before creating this Persona" and a "Configure models" link.
- With no Roles the picker is empty. "Create a simple Role" opens `/roles/new` in a new tab, which the driver does not follow; create the Role first, then use "Refresh Roles".
- The page button and the wizard's final button are both called "Create Persona"; the driver clicks the first match.
- Closing the wizard with unsaved input asks first ("Keep editing" or discard).
- "Chat" leaves the page for a new conversation in Chats.
- A change made while the agent works is saved at once. The work that runs ends with what it started with; the next one uses the change.
- Two windows can change the same agent: what they did to different things is kept from both, for the same field the newest counts and the other text is under "Versions".
- An agent that is turned off takes work and messages, and they wait: its chat says so and offers "Turn on".
- "Undo" is offered for a few seconds. After that, notes come back from "Forgotten", agents and tasks from "Recently deleted".
