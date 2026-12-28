# Start

Routes: `/`

Start is the page of the chats before a chat is open: "What should we do?" above the message box. A person types first and chooses later. Below the box stand at most three chats that need the person or are working, and on the first visit three examples. The first message makes the chat and the page becomes that chat. The box, the setup and connecting an AI are described in `talk.md` (`talk-start-and-setup`).

## Sub-features

- `home-first-message`: the message box with the cursor in it. Enter sends. Who answers, the folder and how much it may do stand below the text, as they were last.
- `home-who-should-answer`: when no AI is connected, sending opens "Who should answer?" below the box, first with the sign-ins found on this computer, and with the main ways to connect one when nothing there can be used yet. The message goes out as soon as one is chosen or connected.
- `home-chats-now`: up to three chats that wait for the person or are working, with a link to each. Chats the person began come before those of automations and other programs, the newest first. “4 more need you” opens the rest under Needs you, and “2 more are at work” opens the working chats. While something waits, the box moves up so that three cards fit into a window of 1280 × 800; it no longer moves once somebody has begun to write. When the cards need the page width, the landscape is gone and the plain background fills the whole window.
- `home-new-answers`: up to three new automation answers, each with its beginning. A line such as “4 new” says how many more there are and opens Automations in the chat list.
- `home-since-last-visit`: after half an hour or more away one line below the box says what happened meanwhile: "Since Friday: 5 finished, 2 wait for you, 1 could not go on". It opens exactly these chats in the list, and is gone when all of them were seen.
- `home-examples`: three examples on the first visit. One press puts its text into the box. Nobody is offered one they cannot do.
- `home-tickets`: the newest open ticket as a card under "Needs you", with who wrote it, "Ask FLUJO", "Mark as done" and a menu; beside it "New ticket" and "See all tickets". On the first visit there is nothing about tickets. FLUJO files one itself when a file with saved values (`${kv:...}`) was damaged; the ticket says where the damaged file is kept. Tickets FLUJO files itself, their labels and the search follow the chosen language. Opening `/?tickets=<label>` (for example from an automation run's "See the ticket on Home") opens the full list filtered to that label.
- `home-usage-signal`: with the first answer (and on Start once there is a chat) one line says that FLUJO counts once a day how many people use it, what it never sends, and that nothing has been sent yet, with "Fine" and "Do not count me". It shows once; nothing is sent before it was shown. The choice stays in Settings.
- `home-other-chats`: "Bring in your chats from Claude Code and Codex", one quiet line below the box when there are some on this computer and the person may look into its folders. It opens the panel of `talk-bring-in-chats`. Used or closed, it is gone for this person. While the list of chats is out of sight (a phone, or the narrow column), the start page itself says "Bringing in chats, 42%" and what came.
- `home-new-version`: one line when there is a newer FLUJO: "FLUJO 3.52.0 is there." with "What is new" (opens in place, or on GitHub when the versions say nothing to people), "Renew now" and "Later" (quiet for a week or until the next version). The first time it also says that FLUJO looks once a day, with "Turn off". While it renews the line says what happens and offers "Stop"; with a full disk it starts the new version only once everything is saved, and says what waits; if that failed, why, and "Try again" repeats the same.
- `home-landscape`: the landscape is drawn around the start page by default. Settings → Appearance can turn it off or show it around every page.

## How to get to it (user POV)

- Open `http://127.0.0.1:<port>/`.
- Choose "FLUJO" at the top of the left column (accessible name "FLUJO: start"), or "New chat".

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill (`launch`); no AI connected yet.

- **Close the first-run tour**: on a fresh instance the guided tour opens by itself on `/`. `node scripts/flujo-drive.mjs click / --role button --name "Close tour"` → "What should we do?".
- **Read the page**: `node scripts/flujo-drive.mjs text /` → "What should we do?".
- **Proof**: an ARIA snapshot and a screenshot of `/` with the message box and the three examples.

## Gotchas

- The tour starts on `/` until it is closed or finished once; its window can stand over the page.
- The tour is started again from Help, where feedback is too.
- The three steps of the earlier dashboard (connect an AI, create an agent, talk to it) are one step now: the first message asks for what is missing.
- The hint to add a private password stands in Settings.
- A throwaway instance never looks for newer versions (`NO_UPDATE_NOTIFIER`), so `home-new-version` does not show there. To see it, start FLUJO without that variable, or answer `/api/update` yourself in the browser.
