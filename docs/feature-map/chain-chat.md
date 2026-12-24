# Chain Chat

Routes: `/chain-chat`

Chain Chat is an experimental, read-only map of a conversation family. One main conversation sits at the top, and every conversation a sub-agent started branches out below it. Each card shows the latest message. The user can expand a card to read that chat in place, open it in Chats, switch between conversation chains, zoom the map, and refresh. Nothing can be sent from here.

## Sub-features

- `chain-chat-map`: the "Top-down conversation flow" map, with cards tagged "Root", "Subflow" or "Parent unavailable", a "{count} conversations" chip and, while something runs, a "{count} active" chip.
- `chain-chat-read`: "Read conversation: <title>" expands a card into a "Conversation preview: <title>" panel, with "Open full chat" and "Close conversation preview".
- `chain-chat-open`: "Open conversation: <title>" jumps to that conversation in Chats.
- `chain-chat-switch`: the "Conversation chain" field picks another chain. It appears only when there is more than one.
- `chain-chat-zoom`: "Map zoom" holds "Zoom in", "Zoom out" and "Reset zoom", plus "Full screen" / "Exit full screen".
- `chain-chat-refresh`: the "Refresh" button. The map also updates itself when a chat of the family changes.
- `chain-chat-empty`: "No conversation chains yet" / "Start or resume a chat and its chain will appear here."
- `chain-chat-error`: "Could not load the conversation chains" with "Try again".

## How to get to it (user POV)

- On a window 1200 px wide or wider, choose `More` in the top navigation, then the `Experimental` tab, then `Chain Chat` (`data-tour="nav-chain-chat"`).
- On narrower screens, choose `Open navigation menu`, then `Chain Chat` under the "Experimental" heading.
- Open `http://127.0.0.1:<port>/chain-chat`.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A fresh instance has no conversations, so it shows only the empty state. A real chain needs at least one chat (which needs an AI model and an agent; see the Talk entry). A branching chain needs an agent that calls another agent. If that cannot be set up, report the map, read and open steps as unmet.

- **Open**: `node scripts/flujo-drive.mjs open /chain-chat` → the heading "Chain Chat" and the "Experimental" chip. On a fresh instance it shows "No conversation chains yet".
- **Read a conversation** (needs a chain): `node scripts/flujo-drive.mjs click /chain-chat --role button --name "Read conversation" --then-shot chain-read.png` → the inline conversation preview.
- **Zoom**: `node scripts/flujo-drive.mjs click /chain-chat --role button --name "Zoom in" --then-shot chain-zoom.png`.
- **Proof**: an ARIA snapshot and a screenshot of the map with at least one card, or of the empty state if no chain could be created.

## Gotchas

- The page never sends messages. Chat in Chats first, then come back.
- The map loads a skeleton first ("Mapping conversation chains…"). Wait for a card or the empty-state text before taking proof.
- Very large chains are cut down to the most recently updated conversations, and a notice says so.
