# Meetings

Routes: `/meetings` (an old address: it leads to the same place among the chats)

A meeting is a chat in which several talk with each other and with the person: agents, agents with memory, AIs, and those of other machines and programs. It begins in "New chat" with one panel, stands in the chat list, and everything about it is in the details of its chat. There is no page of its own.

## Sub-features

- `meetings-start`: "Meeting" under "Who answers" (and in "Add" of the message box) opens the panel "Meeting": "Who takes part", "What it is about" with files, "Folder and branch", "Rounds at most", and the rest under "More". The AI of the last chat and one more take part already, so a sentence is enough for "Start the meeting". What was chosen is kept and is there the next time.
- `meetings-people`: "Add somebody" has a search over AIs, agents and agents with memory, "First this, then that", "Connect an AI", and "On other machines and services" with the linked machines and outside agents. A press on somebody shows what is different about them here: their name, the ability of an agent with memory, "Add a second time" and "Take out of the meeting". Two are enough; there is no most. An agent with memory that leaves the meeting does its other work again as soon as its last answer there has ended.
- `meetings-ways`: under "More": "Who leads" and "How they lead", "How they decide", "When somebody cannot answer", and "How many work at once" (without a choice as many as the computer can).
- `meetings-talk`: the talk shows every voice with its name and picture. At its end stand those who work now, with the last line of what they say, and "Next: …" for those who wait for their turn. Votes, small groups, private words and whoever comes or goes are one line each. An answer of another machine says so, with "Open on <machine>".
- `meetings-say`: the message box works at any time. "Everybody" beside it chooses one who is to answer. What is written while they talk is heard from the next turn on, also in the last round by those who already answered; after the end a message gets one round of answers. After each message the choice is "Everybody" again.
- `meetings-without-somebody`: somebody who fails, is deleted, switched off or used up is said in one line with the reason; the others go on, and "Take somebody else" opens who takes part. They are asked again once their AI answers again, or when the person lets the meeting go on. Who was deleted before the first message is left out in the same way. While a meeting waits for an agent with memory that is busy or switched off, the end of the talk and "Details" say whom it waits for.
- `meetings-details`: "Details" → "Meeting": the round and time with "Stop" or "Go on" and "More rounds" (after "Stop", "Go on" asks only who has not answered in that round yet), "Who takes part" (a press opens what one of them did), "Change who takes part and how it goes" (counts from the next round), "Votes" with "Put something to the vote", "Small groups", "Your notes" (only for the person), "Give work to an AI team", and the meeting it goes on from.
- `meetings-after`: "One more round" and "New meeting about this" at the end of the talk. The new meeting opens the panel with the same people, and what everybody heard in the first one goes along as a file. "Export" in the menu of the chat saves it. Private words, what was said in small groups and your notes stay out of that file and of every copy an AI gets; "Export" has them. A meeting has no "Duplicate".
- `meetings-list`: "All meetings" in the menu of the chat list shows only meetings, also those that automations, tasks, agents and Ask FLUJO began: such a row says "From “<chat>”". "New meeting" stands above them. Stop, rename, pin, delete with "Undo" and search are those of every chat. A meeting stands at the time something last happened in it; opening it changes neither that time nor its place. Second opinions stand in their chat (see `talk-second-opinion`).
- `meetings-from-agent`: "Start a meeting" in the menu of an agent with memory opens the panel with that agent in it.

## How to get to it (user POV)

- Choose "New chat", then the name of the AI in the message box, then "Meeting".
- For all of them: "More for the chat list" beside the search in the left column, then "All meetings".
- Choose "Start a meeting" in the menu of an agent with memory.
- For a meeting on another machine: choose the machine on the page `Machines`, then "Meetings (n)" under "What it has" (see `fleet-meetings`).
- Addresses: `/?meeting=` for the panel (`/?meeting=<id>` with that agent with memory in it), `/?list=meetings` for the list, `/chat?conversation=<id>` for one meeting. `/meetings`, `/meetings?new=1` and `/meetings?meeting=<id>` lead there.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A meeting needs an AI and somebody else; with one AI the built-in agent "FLUJO" is the second.

- **Open the panel**: `node scripts/flujo-drive.mjs aria /?meeting=` → "Who takes part".
- **Old addresses**: `steps` on `/meetings?new=1`: expect-text "What it is about".
- **See who can come from elsewhere**: `steps` on `/?meeting=`: click button "Add somebody", click button "On other machines and services", expect-text "No other machine is connected yet.", expect-text "Agents of other programs".
- **Start a meeting and follow it** (needs an AI): `node scripts/flujo-drive.mjs steps / --file docs/feature-map/steps/meetings-start-and-follow.json` starts one with a sentence, waits for the end of its round, asks for one more, puts something to the vote, writes a note and finds it under "All meetings" (`meetings/over.png`, `meetings/list.png`).
- **Two machines**: `npm run journey:meetings -- --proof-dir <folder>` after `npm run build` (see `fleet-meetings`).
- **Proof**: an ARIA snapshot and a screenshot of the running or finished meeting.

## Gotchas

- "Start the meeting" begins at once and uses the AIs. The box on Start sends the same way while a meeting is chosen there.
- They ask the person as it is chosen for the meeting ("When it asks you" in the panel and below the box); a meeting begins with what the person chose last. Meetings from before that choice do not ask.
- On a FLUJO without an AI the panel says "A meeting needs at least two." and "Start the meeting" stays off. "Add somebody" → "Connect an AI" is the way on.
- "On other machines and services" asks every linked machine first, which can take a while when one is away. Outside agents do not wait for them.
- A meeting that runs updates by itself. Wait for "The meeting is over" before the last picture.
