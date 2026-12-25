# Connected chats

Routes: `/chain-chat`

Chats that belong together (a chat, its helpers, their helpers) are shown in the details of a chat: "Details" → "Progress" → "Connected chats". The old address leads there: it opens the chat that was used last with all chats that belong to it, as an indented list with the chat that began it at the top.

## Sub-features

- `chain-chat-map`: "Connected chats" lists the whole family from the first chat on, each with its sign ("Working", "Needs you", "Done") and its last words. The chat one came from is marked.
- `chain-chat-open`: a chat of the list opens in the page; "Back" of the browser returns.
- `chain-chat-live`: the list changes by itself when a chat of the family changes.
- `chain-chat-short`: in "Details" → "Progress" the nearest chats stand under "Connected chats"; "Show all of them" opens the whole list.
- `chain-chat-empty`: without a chat the address opens Start.

## How to get to it (user POV)

- Open a chat with helpers, then "Details" → "Progress" → "Connected chats".
- Choose "More for the chat list" beside the search in the left column, then "Connected chats".
- Open `http://127.0.0.1:<port>/chain-chat`.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A fresh instance has no chats, so the address opens Start. `node scripts/flujo-drive.mjs seed --size little` brings chats with helpers.

- **Open**: `node scripts/flujo-drive.mjs open /chain-chat` → "What should we do?" on a fresh instance.
- **Read the family** (needs a chat with helpers): open `/chat?conversation=<id>&details=map` → the panel "Connected chats".
- **Proof**: an ARIA snapshot and a screenshot of the panel "Details" with "Connected chats".

## Gotchas

- The panel stands over the talk below 1200 px and is a page of its own on a phone.
- A helper opened from here shows a card "Started by …" that leads back.
