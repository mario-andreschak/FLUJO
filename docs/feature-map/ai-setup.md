# AI Setup

Routes: `/models`, `/models?add=1`, `/models?add=manual`, `/models?edit=<id>`

Here the user connects the AI that every agent and conversation uses, and manages those connections. A guided wizard asks a few plain questions (experience level, how to pay, online or offline) and then creates ready-to-use model connections for services such as OpenRouter, Requesty, Claude, ChatGPT/Codex, Gemini, Azure OpenAI or a local Ollama model. Experts can fill in every model field by hand. Each saved connection appears as a card that can be tested, edited, duplicated, moved into a folder, starred, turned into an agent or deleted. A fallback policy can list several models to try in order.

## Sub-features

- `ai-setup-list`: the cards of saved AI connections, with "Search AI connections…", "Group cards" and "Sort models". Empty state: "Your AI is not connected yet".
- `ai-setup-wizard`: "Connect AI" opens the "Let’s connect your AI!" wizard with "No idea", "I know a bit" and "I’m an expert".
- `ai-setup-manual`: "More AI connection options" → "Manual creation" opens the full "Connect your AI" form (Display name, Provider, API key, Technical name and more), saved with "Save".
- `ai-setup-test`: "Test model" on a card asks the AI one short question. The window says "The AI answered." with its answer, or "The AI did not answer." with the provider's reason. The technical checks sit under "Show details".
- `ai-setup-edit`: "Edit model" opens the "Edit AI connection" form.
- `ai-setup-card-actions`: "Duplicate model", "Move model to folder", "Delete model" and a star for favourites. "Delete model" first asks "Delete “<name>”?" ("This can’t be undone.", "Cancel", "Delete model"). With sign-in for several people on, also "Copy to a team workspace: <name>".
- `ai-setup-shared-editing`: with sign-in for several people on, "Edit AI connection" says "<name> is editing this too…", a save after someone else's opens "Someone else saved first" ("Compare", "Load their version", "Save mine anyway", "Keep editing"), and "Who changed what" lists every change with "Restore this version". A restore never changes the stored key.
- `ai-setup-convert-to-agent`: "Convert <model> to an agent" opens "Convert model to agent" with "Agent name", optional connected apps and "Save and open".
- `ai-setup-fallback-policy`: "Create fallback policy" opens the "Fallback policy" dialog. The button appears once at least two AIs are connected.
- `ai-setup-antigravity-sign-in`: the "Google sign-in for Antigravity" box, in the wizard's "Antigravity CLI" step and in the form of an Antigravity model without an API key. It says "Checking the Google sign-in of Antigravity on this computer…", then "Signed in to Google through Antigravity on this computer." with "Sign out" (which asks again with "Sign out of Google" or "Stay signed in"), or "Antigravity is not signed in to Google on this computer." with "Sign in with Google". Signing in shows "Open Google sign-in" (opens Google in a new tab), the field "Code from the Antigravity page", "Finish sign-in", "Cancel" and how long the link still works. With several people on, only the first admin sees the buttons; everyone else sees why not.
- `ai-setup-allowance`: the "Subscription allowance" panel shows one bar per subscription account (Claude, Codex, Antigravity) with "N% left", coloured green, amber or red, and "Refresh". Without a current number it says "No reading yet", "Outdated", "Partial reading", "Usage not exposed", "Usage check paused", "Check failed" or "FLUJO can't read usage" instead of a bar. The same bar sits on model cards, fallback policies, agents and Personas; clicking an account opens that account's windows and models. Clicking the panel's title folds it to one line ("Claude 63% left · Codex 40% left") and opens it again; FLUJO remembers the choice in this browser. A Codex bar also moves on its own while a Codex conversation runs, from the plan limits Codex reports during the run.

## How to get to it (user POV)

- Choose "AI Setup" in the top navigation (`data-tour="nav-models"`).
- Choose "Connect AI", "Test model" or "Open AI setup" on step 1 of the home page.
- Open `http://127.0.0.1:<port>/models` directly. Add `?add=1` to open the wizard, or `?edit=<id>` to open one connection's form.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill; a fresh instance has no models configured. A real test needs a working provider key, which a throwaway run usually does not have.

- **Open the page**: `node scripts/flujo-drive.mjs open /models` → heading "AI Setup" and, on a fresh instance, "Your AI is not connected yet".
- **Open the wizard**: `node scripts/flujo-drive.mjs click /models --role button --name "Connect AI" --then-shot ai-setup-wizard.png` → "Let’s connect your AI!" with three experience choices.
- **Open the manual form**: use `steps /models --file <steps.json>`: click button "More AI connection options", click menu item "Manual creation", fill "Display name", then `aria` → the "Connect your AI" form with the name filled in.
- **Antigravity sign-in box**: use `steps /models?add=1 --file <steps.json>`: click "No idea", "I already subscribe", then the "Antigravity CLI" card, wait for the region "Google sign-in for Antigravity", then `aria`. A throwaway run must never start the real agy on a Google account: nobody may sign in to a real account in a check, and agy may open a browser on this computer. `flujo-drive.mjs launch` therefore loads `scripts/agy-standin-preload.cjs` into the throwaway server by default. It replaces agy for the Google account with FLUJO's stand-ins, `__tests__/model/fixtures/agyAcpPeer.cjs` (authenticate answers "Authentication required") and `__tests__/model/fixtures/agyLoginPeer.cjs` (prints a well-formed made-up Google link); it answers FLUJO's runtime check itself and refuses Google's installer, so the person's own agy is neither run nor updated. A Gemini API key model gets the scripted peer, or the checked agy named by `FLUJO_STANDIN_AGY` (run with `SSH_CONNECTION` and a closed proxy), pointed at a stand-in model with `FLUJO_STANDIN_GEMINI_URL`. Never use `launch --real-agy` in a check. Such a run shows "Antigravity is not signed in to Google on this computer.". "Sign in with Google" then shows "Open Google sign-in" and "Code from the Antigravity page": never open the link, and choose "Cancel". For the model list itself, use a model with a Gemini API key and a stand-in model server.
- **Proof**: an ARIA snapshot and a screenshot of the model list, or of the wizard or form that was opened.

## Gotchas

- Every driver command is a new browser session, so a dialog opened by one `click` is gone in the next command. Use `steps` for anything that needs more than one click, or deep links such as `/models?add=1`.
- "Saved" does not mean "works". The wizard says so too, and its last step offers "Test <model>" for the first saved connection. A test sends a real request and may use provider credits.
- The search box has only a placeholder, no label, so `fill --label` will not find it.
- "I’m an expert" in the wizard skips the questions and opens the manual form.
- With Provider "Ollama" the manual form needs no API key ("Not needed for Ollama or another local server. Leave it empty."); it stores the same placeholder as the wizard. Any local OpenAI-compatible server works this way (LM Studio, vLLM, llama.cpp, the stub model of `npm run journey:first-use`): the provider list heads that group "On this computer: Ollama, LM Studio, vLLM, llama.cpp" and the Base URL help gives an LM Studio example address.
- Offline (Ollama) and subscription routes check or install tools on the machine running FLUJO. Do not let a run install software.
- The Antigravity model list in the form loads once when the form opens, again with "Reload models", and after a sign-in or sign-out; it never reloads on a timer (Codex still does, every minute). Without an API key, that list is also the sign-in check: every load starts the Antigravity CLI on the computer's Google sign-in, so in a throwaway run keep it off the real sign-in (see the sign-in box above). When FLUJO may not use that sign-in (Google suspended it, or with several people someone other than the first admin opens the form), the sign-in box shows FLUJO's reason and what to do.
- The wizard no longer shows terminal commands or an "I completed sign-in" checkbox for Antigravity: FLUJO installs the CLI itself and signs in through it. "Connect Antigravity models" without a key needs the sign-in box to say "Signed in…" first; otherwise it answers "Sign in with Google below, or enter a Gemini API key.".
- The Google link of a sign-in works for five minutes. Closing the form or the wizard while the link shows cancels that sign-in. While a sign-in or sign-out runs, Antigravity runs without a key wait until it is done.
- Provider model lists hide models known not to support tool calls (for example image generators) unless the provider lists nothing else. Then the tool-less models are shown so the list is not empty.
- The allowance panel appears only when a subscription connection exists, and a throwaway instance has no real subscription, so it can only show the wording states. Percentages from real accounts need the owner's own logins; `docs/features/models/subscription-allowance.md` lists what each state means.
- The "Connect AI" button carries `data-tour="add-model"`; the page itself carries `data-tour="models-overview"`.
- "Copy to a team workspace: <name>" appears only while sign-in for several people is on (Settings → "Users and sign-in"). Its dialog lists only workspaces the person may change; keys, passwords and sign-ins stay behind and the result lists what to enter in the team workspace. A copied app starts turned off.
- In "Connect your AI" / "Edit AI connection" only the connection fields show at first (Display name, Provider, address, API key, Technical name). Description, creativity, effort and thinking, priority, "FLUJO guidance" (Automatic, Full or Light, with a line such as "Automatic: Full, not measured for this model yet"), a "Saved reasoning pattern" with "Remove" when an older FLUJO saved one, "Context window (tokens)", turn and output limits sit under "Show advanced options"; the choice to keep it open is remembered, and it opens by itself when one of those fields has an error.
