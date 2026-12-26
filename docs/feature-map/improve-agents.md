# Improve agents

Routes: `/harness`

FLUJO writes better instructions for one step of an agent, tries them on examples (from the user's chats or written by hand) and says honestly what the result proves. The user puts the better version to use and can go back at any time. Tests run in the background, wait when the AI plan is empty and go on after a restart. A step can also improve by itself. All this stands in the tab "Improve" of the agent's own page; the page "Improve agents" shows the same for any agent and all tests in one list.

## Sub-features

- `improve-agents-target`: on the agent's page "Which step" chooses the step when several use an AI; on "Improve agents" it is "Agent and step", and "No agent, only instructions" tests plain text.
- `improve-agents-from-chats`: "Make examples from my last chats" chooses the newest requests; the checklist changes the choice, "Show older ones" loads more.
- `improve-agents-examples`: each example is used for "Learning" or the "Final check", with texts an answer has to or must not contain and "Write the answer of a tool"; "Add an example" and "Remove". "More settings" has what a good answer does, the rounds and the tools that really run.
- `improve-agents-unfinished`: a test that was not started stays on this device for its step, also after another tab, a reload or in another window. It goes when it is started or with "Start over"; "Bring back what stood here before" undoes that.
- `improve-agents-run`: "Start the test"; "Pause", "Go on", "Stop", "Change and test again", "Save as a file".
- `improve-agents-result`: what was found and what it proves, both versions side by side, each example with every answer; "Use the better version" (an agent) or "Make an agent from it" (only instructions).
- `improve-agents-versions`: "Go back to these instructions", "Use these instructions", "Show its test", "What happened when".
- `improve-agents-by-itself`: the switch "Improve by itself" and "Settings for improving by itself", which save when a field is left.
- `improve-agents-list`: "All tests" with "Show older ones". "Delete the test" works at once and offers "Undo"; "Recently deleted" above the list restores it for 30 days.

## How to get to it (user POV)

- "Agents" → "Edit" on an agent → the tab "Improve", or "Versions, tests and sharing" → "Improve" in its details.
- On the page of an agent with memory: "More for <name>" → "Improve".
- "Agents" → "More for this list" → "All tests".
- Open `http://127.0.0.1:<port>/flows?flow=<id>&mode=edit&tab=improve`, or `/harness` for all tests. `/harness?flowId=<id>` has that agent chosen.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. Running a test also needs an AI under AI models.

- **Open the page**: `node scripts/flujo-drive.mjs open /harness` → heading "Improve agents" and the "New test" form.
- **Read the form**: `node scripts/flujo-drive.mjs aria /harness --out improve-form.aria.txt` → the fields above and the "Start the test" button.
- **Add an example**: `node scripts/flujo-drive.mjs click /harness --role button --name "Add an example" --then-shot improve-example.png` → one more example.
- **From chats to a better version and back** (needs an AI stand-in that can improve instructions, a local app "greeter" and an agent "Shop helper" with three answered chats that used it; `npm run journey:feature-steps` sets this up on the production build): `node scripts/flujo-drive.mjs steps "/harness?flowId=shop-helper" --file docs/feature-map/steps/improve-agents-journey.json` makes examples from the chats, starts a test, uses the better version and goes back; the tool only answers with what the chats recorded, and at the end the agent has its own instructions again.
- **Proof**: a screenshot of a finished test with its result, and of the versions after going back.

## Gotchas

- A test asks the AI real questions (the page says at least how many) on the user's plan.
- Closing the page does not stop a test.
- Tools without a recorded or written answer make an example "Not tried"; the page names the tool.
