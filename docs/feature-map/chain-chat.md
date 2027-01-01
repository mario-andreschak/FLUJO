# Connected chats

Routes: `/chain-chat`

Chats that belong together (a chat, its helpers, their helpers) are shown in the details of a chat: "Details" → "Progress" → "Connected chats". Which chats have others that belong to them says the list: "More for the chat list" → "Connected chats", and the old address too, show only the chats with helpers, each with "3 helpers" that opens the chats under it. No chat is opened for the person.

## Sub-features

- `chain-chat-list`: "Connected chats" in the menu of the list shows the chats with helpers. A line at the head of the list says so, with "Show all chats".
- `chain-chat-map`: "Connected chats" lists the whole family from the first chat on, each with its sign ("Working", "Needs you", "Done") and how long it took. The chat one came from is marked.
- `chain-chat-open`: a chat of the list in the left column opens in the page and "Back" of the browser returns; in "Details" another chat of the family opens in the panel with "Back" in its header, and pressing the opened chat closes the panel.
- `chain-chat-live`: the list changes by itself when a chat of the family changes.
- `chain-chat-short`: in "Details" → "Progress" a chat's helpers stand under "Helpers", and "Connected chats" offers "Open the chat that started this one" and "Show all of them".
- `chain-chat-empty`: while no chat has a helper, the list says "No chats are connected yet." and how they come to be.

## How to get to it (user POV)

- Open a chat with helpers, then "Details" → "Progress" → "Connected chats".
- Choose "More for the chat list" beside the search in the left column, then "Connected chats".
- Open `http://127.0.0.1:<port>/chain-chat`.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A fresh instance has no chats, so the list says that none are connected. `node scripts/flujo-drive.mjs seed --size little` brings chats with helpers.

- **Open**: `node scripts/flujo-drive.mjs open /chain-chat` → Start, and "No chats are connected yet." in the list of a fresh instance.
- **Read the family** (needs a chat with helpers): open `/chat?conversation=<id>&details=map` → the panel "Connected chats".
- **Proof**: an ARIA snapshot and a screenshot of the panel "Details" with "Connected chats".

## Gotchas

- The panel stands over the talk below 1200 px and is a page of its own on a phone.
- A helper opened in the page shows "Asked by …" in its head, which leads back.
