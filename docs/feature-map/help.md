# Help

Routes: `/docs`, `/docs/api`

One page for a person who is stuck or new. At the top a question goes to FLUJO's own helper, who answers in a chat. Below stand seven short guides for the first week, the keys, the tour, reporting a problem, what is new, and folded at the end what developers need. The searchable list of every address other programs can use has its own page, `/docs/api`.

## Sub-features

- `help-ask`: "Ask FLUJO": a message box. "Ask" or Enter starts a new chat with FLUJO's own helper and opens it; Shift+Enter makes a new line. When it does not get through, the question stays. When the person deleted this helper (the agent "FLUJO"), it stays deleted, the page says so and the button is "Bring it back and ask". Without an AI model that can use tools the box is not there; the page says so and leads to "Add an AI model".
- `help-guides`: "Your first week" with "Start a chat", "Make an agent", "Keep an agent with memory", "Connect an app", "Let it run by itself", "Use another computer" and "Come back after a few days", folded. Each leads to its page and to more reading on GitHub.
- `help-keys`: "Keys" with "All keys for your chats", folded: the same list that "?" and Ctrl+/ open on every page.
- `help-tour`: "Tour" with "A walk through FLUJO" (the guided tour; it never opens by itself) and "Learn by doing", which remembers where the person stopped.
- `help-problem`: "Report a problem": the button of the same name opens one field. "FLUJO adds its version and your system" shows what comes along; "Open on GitHub" opens the report there for the person to send.
- `help-diagnostic-report`: under it, folded, "A report about this FLUJO, to send along" → "Create report" shows a read-only "Report (read it before you share it)" with "Copy" and "Save as file". It holds versions, counts and error counts only and is never sent (`GET /api/diagnostics/report`). Its "Runs" line splits every run into finished, failed, stopped, paused (waiting for an approval or the debugger), ended at a limit and unfinished, so the parts add up to the total. Testers in the user pilot share it by hand (`docs/pilots/product-fit/tester-guide.md`).
- `help-phone`: "Use FLUJO on your phone" with "Show me how", which opens the page `/phone` (`phone.md`).
- `help-feedback`: "Are you happy with FLUJO?": "Yes" or "Not really" and, if the person likes, up to 255 characters. "Send" thanks for it; while it does not get through, the page says why and offers "Open on GitHub".
- `help-news`: "What is new" leads to the changes in each version.
- `help-developers`: "For developers" → folded "Use FLUJO from other programs": the base address and "All addresses (API)".
- `help-api-reference`: `/docs/api`, heading "Addresses for other programs (API)", with "Address" and the address of this FLUJO.
- `help-api-search`: a search box ("Search the addresses…") that filters the list by the address, its method, its description and the name of its group, as they stand on the page; no match shows "Nothing found for …".
- `help-api-contents`: "Jump to a group" lists every group shown, with its number of addresses; each one jumps to that group. It follows the search box.
- `help-api-groups`: groups such as "Chat — OpenAI compatible", "Chats and runs", "AI models", "Agents", "Automations" and "Apps (MCP servers)".
- `help-openapi-download`: "Download OpenAPI 3.1 (JSON)" saves `flujo-openapi.json`.
- `help-workspace-header`: when a workspace other than the default is selected, "Current workspace: …" shows the header to send with requests.

## How to get to it (user POV)

- Choose "Help" in the left column (`data-tour="nav-docs"`, at the bottom).
- Open `http://127.0.0.1:<port>/docs`. `#ask`, `#guides`, `#tour`, `#problem`, `#news` and `#developers` go to a part; links to a group of the old list (`/docs#flows`) lead to `/docs/api#flows`.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. Both files need an AI model that can use tools; without one the page shows "Add an AI model" in place of the box.

- **Walk the page** (needs the stand-in model; `npm run journey:feature-steps` connects it): `node scripts/flujo-drive.mjs steps /docs --file docs/feature-map/steps/help-page.json` → opens a guide, creates the report and goes to the list of addresses.
- **Open the page**: `node scripts/flujo-drive.mjs open /docs` → heading "Help".
- **Ask a question** (needs the stand-in model; `npm run journey:feature-steps` connects it): `node scripts/flujo-drive.mjs steps /docs --file docs/feature-map/steps/help-ask.json` → a chat opens with the question in it and FLUJO answers there.
- **Start the tour**: `steps /docs`: click button "Start the tour" → the guided tour appears.
- **Read the reference**: `node scripts/flujo-drive.mjs text /docs/api` → the base address and every address with its group.
- **Proof**: an ARIA snapshot and a screenshot of the page.

## Gotchas

- A fresh FLUJO has no AI, so the page shows "Add an AI model" where the message box stands otherwise.
- "Download OpenAPI 3.1 (JSON)" starts a browser download; a screenshot will not show it.
- "Read more (English)" and "Changes in each version (English)" are links to the project on GitHub and need internet.
- The report needs FLUJO unlocked; while it waits for the password, "Create report" shows a warning instead. A part that cannot be read in five seconds is listed under "Could not read" and is tried again on the next "Create report".
