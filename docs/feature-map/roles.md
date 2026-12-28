# Templates for agents

Routes: `/roles`, `/roles/new`, `/roles/[roleId]`, `/roles/[roleId]/edit`

A template says what an agent does and how it works: a name, a text and the apps it should have. FLUJO brings some, and a person writes their own. Templates have no page of their own: they stand in "New agent" → "Start from a template". Each one can become an agent with steps ("Create an agent") or an agent with memory ("Create one with memory"). The addresses of the earlier pages lead there. An agent with memory keeps its own copy, so changing or deleting a template never changes it.

## Sub-features

- `roles-list`: "Start from a template" with "Search templates" and one row for each: its name and how it begins. "Recently deleted" stands below.
- `roles-create`: "New template" has the fields "Name" and "What it does and how it works", "Apps it should have" and "Create".
- `roles-choose-apps`: "Apps it should have" is a choice of the connected apps; an agent made from the template gets the chosen ones.
- `roles-detail`: a click on a template shows its whole text, the apps it brings, how many agents with memory use it and its "Abilities", with "Back" to the list.
- `roles-use`: "Create an agent" makes an agent whose AI step has the text and the apps and opens its page. "Create one with memory" goes on to [An agent with memory](personas.md) with the template chosen.
- `roles-edit`: "More for <name>" → "Edit" opens the same fields; "Save" makes a new version.
- `roles-actions`: "More for <name>" has "Edit", "Duplicate" and "Delete", which works at once and offers "Undo".
- `roles-history`: "Versions" at the end of a template lists all of them, "In use now" on the present one and "Use this version" on the others.

## How to get to it (user POV)

- "Agents" → "New agent" → "Start from a template", or "Agents" → "More for this list" → "Templates".
- Open `http://127.0.0.1:<port>/flows?new=template`. `/roles` leads there, `/roles/new` to a new template, `/roles/<id>` and `/roles/<id>/edit` to that one.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. No model is needed to write a template. "Apps it should have" is missing while no app is connected.

- **Open the list**: `node scripts/flujo-drive.mjs open "/flows?new=template"` → "Start from a template" with "New template".
- **Write one, use it, delete it and bring it back** (needs the stand-in model; `npm run journey:feature-steps` connects it): `node scripts/flujo-drive.mjs steps /roles --file docs/feature-map/steps/roles-template.json` starts at the old address, writes the template "Reader", makes an agent from it whose step says what the template says, then deletes the template and takes that back with "Undo".
- **Proof**: a screenshot of the template and of the agent made from it.

## Gotchas

- "Create" stays off until both fields have text.
- A template that agents with memory use can be deleted. They stay as they are, and "Recently deleted" keeps the template for 30 days.
- Two windows can save the same template: changes to different fields are both in the newest version.
- "Archive" is gone, because "Delete" can be taken back. Templates put away in an earlier FLUJO stand under "Archived" at the end of the list, each with "Bring back".
