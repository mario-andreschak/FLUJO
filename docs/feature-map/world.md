# World

Routes: `/world`

The World is a full-screen, playful front door to FLUJO. An animated companion greets the user, helps connect the AI they already use (a saved model, a Codex or Claude subscription on this machine, or other providers), and then takes requests by typing or by voice. "Explore my world" shows a map whose landmarks stand for parts of FLUJO (models, apps, agents, Personas, routines, meetings, packages, past results, settings); choosing one lists what is there and opens the real FLUJO page in a panel inside the World. The user can also talk to a specific agent or Persona from the map, and change the companion's look and the language.

## Sub-features

- `world-welcome`: the companion with the heading "What shall we do today?", ready to work with the AI that answers new chats, or "A world waiting to wake." while no AI is connected.
- `world-connect`: "Find my AI", or the name of the AI in "Options" to take another one for the World alone, opens the "Connect your AI" dialog: it scans this machine ("Looking for connections…"), lists choices plus "More AI options", and tests the chosen one with "Connect and verify"; "Search again" rescans. When a newly saved connection does not work, corrected values are saved to that same connection and can be checked again.
- `world-composer`: a text box labelled "Talk to me or write here…", "Send", and a microphone button "Talk" (only when voice is available); "Stop work" while it works; "See details" opens the conversation.
- `world-talk`: after "Talk", speech, answers and the conversation may have any length. Long speech becomes one message, a long answer goes on when the AI reaches its limit or loses its connection, and "Mute voice" or speaking ends it at any time. An interrupted answer is remembered as far as it was heard.
- `world-map`: "Explore my world" toggles the map with the landmarks "Headwater Springs", "Connector Harbor", "Agent Workshop", "Homes", "The Lockworks", "Gathering place", "Riverside Market", "Archive" and "Control House".
- `world-place`: a landmark opens a side sheet with everything there, however much it is: more comes while scrolling. "Talk · <name>" stands under agents and Personas that can chat; "View all" opens the real page in an "Open in FLUJO" panel. "Connector Harbor" also has "Open a view" (every view of every app, in a window above the World), and "Archive" has "New chat", which begins one in the panel.
- `world-many`: a few things of each kind stand near and are drawn in full; all others are small lights far away. The number beside a landmark counts all of them. While the window is hidden the World draws and reads nothing.
- `world-options`: the "Options" button opens settings: the AI in use (change it), "Language" (the seven app languages), the companion style (Moss, Orbit, Spark), "Hear the companion" and "Voice uses" (which saved OpenRouter model pays for the voice) when voice is available, "To talk with your voice, add an AI model from OpenRouter." with "Add an AI model" when it is not, and "Open in FLUJO" and "New chat" once a conversation exists.

## How to get to it (user POV)

- Choose "Open the world" on Start, below the message box. It stands there once an AI is connected, unless the landscape is turned off.
- Choose "Open the world" in Settings under "Appearance".
- Open `http://127.0.0.1:<port>/world` directly.
- The flujo mark in the World's top left goes back to the normal home page.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. With no model it shows the welcome and "Find my AI"; real requests need a connected AI that passes the test.

- **Open the page**: `node scripts/flujo-drive.mjs open /world` → heading "A world waiting to wake." (or "What shall we do today?" when an AI is ready).
- **Open the map**: `node scripts/flujo-drive.mjs click /world --role button --name "Explore my world" --then-shot world-map.png` → the landmarks on the map.
- **Open a place**: use `steps /world --file <steps.json>`: click button "Explore my world", click button "Agent Workshop", then `aria` → a sheet titled "Agent Workshop" listing agents, or "This place starts with you.".
- **Open the connect dialog**: `node scripts/flujo-drive.mjs click /world --role button --name "Find my AI" --then-aria world-connect.aria.txt` → dialog "Connect your AI" with the found connections and "More AI options".
- **Proof**: an ARIA snapshot and a screenshot of the World with the map open.

## Gotchas

- In the World the left column shows only its icons until someone makes it wide, and FLUJO remembers that for the World alone. Without a column beside the page, the menu button stands before the name of the World.
- On a phone, a cloud worker serves the World through `scripts/worker-phone-host.mjs`, which the worker's own image starts; nothing in this repository does.
- The World follows the app language, and its language setting changes the language of the whole app.
- "Connect and verify" saves a model and runs a real test against the provider. A Claude choice asks for a token; never paste a real one in a test run.
- Sending text before any AI is connected opens the connect dialog instead of sending (or starts voice, when voice is available).
- Choosing "Headwater Springs" on the map opens the connect dialog, not a list.
- The page reads its data again when something changes, and a red notice "Some parts of the world are unavailable. Try again." can appear when some data fails to load.
