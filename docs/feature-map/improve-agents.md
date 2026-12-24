# Improve agents

Routes: `/harness`

FLUJO writes better instructions for one step of an agent, tries them on examples (from the user's chats or written by hand) and says honestly what the result proves. The user puts the better version to use and can go back at any time. Tests run in the background, wait when the AI plan is empty and go on after a restart. A step can also improve by itself.

## Sub-features

- `improve-agents-target`: "Agent and step" chooses what to improve; "No agent, only instructions" tests plain text.
- `improve-agents-from-chats`: "Make examples from my last chats" chooses the newest requests; the checklist changes the choice, "Show older ones" loads more.
- `improve-agents-examples`: each example is used for "Learning" or the "Final check", with texts an answer has to or must not contain and "Write the answer of a tool"; "Add an example".
- `improve-agents-run`: "Start the test"; "Pause", "Go on", "Stop", "Delete the test", "Change and test again", "Save as a file".
- `improve-agents-result`: what was found and what it proves, both versions side by side, each example with every answer; "Use the better version" (an agent) or "Make an agent from it" (only instructions).
- `improve-agents-versions`: "Go back to this version", "Use this version", "Show its test", "What happened when".
- `improve-agents-by-itself`: the switch "Improve by itself" and its settings.
- `improve-agents-list`: "All tests" with "Show older ones"; each test can be deleted from the list.

## How to get to it (user POV)

- On a wide window, choose "More" in the top navigation, then "Improve agents" (`data-tour="nav-harness"`).
- On a window 1199 px wide or narrower, choose "Open navigation menu", then "Improve agents".
- In the agent editor and on the page of an agent with memory, the link to it opens the page with that agent chosen.
- Under "More" → "Help" → "FLUJO help", "Improve agents" opens its online guide (not this page).
- Open `http://127.0.0.1:<port>/harness` directly, or with `?flowId=<id>`.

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
