# Views of apps and the dashboard

Routes: `/dashboard`

Some apps bring pages of their own, such as a file browser, a board, a terminal or a live browser. FLUJO calls them views. A view lives once and goes on wherever a person puts it: in the talk, beside the chat, in a window above every page, or on the dashboard. What they clicked and typed in it stays. How it works is in `docs/architecture/app-views.md`.

## Sub-features

- `app-views-talk`: the answer of an app stands in the talk as a card with the name of the app. "Open" shows its view there, "Hide" puts it away. When the view stands somewhere else the card says where ("Shown beside the chat", "Shown beside another chat", "Shown in a window", "Shown on the dashboard") and "Show" leads to it. An app that knows a place beside the chat goes there by itself with a new answer, until the person brings one back or closes it. With "Ask before a view of an app opens" in Settings it waits for a click.
- `app-views-menu`: every view has "…" ("More for Board"). "Where it stands" has "In the chat", "On the left", "On the right", "Above the chat", "Below the chat", "In a window" and "On the dashboard", with a mark at the one where it is; then what it can show, which chat it belongs to, "Full screen", "Further to the front" and "Further to the back", "Start it again" and "Close". On a phone "Beside the chat" stands for the four sides, and there are no windows.
- `app-views-sides`: beside the chat a view stands at the left, at the right, above or below. Several on one side are tabs (arrow keys, Home and End; Delete closes one), and a tab with something new has a dot. "Side by side" shows all of them at once, "Fold away" leaves their names at the edge, and "Open again" brings them back. The edge can be pulled or moved with the arrow keys, and a tab can be pulled to another side. The talk always keeps its room; what does not fit folds to its names. Each chat has its own views, and the ones of another chat go on meanwhile. Nothing stands over the message box.
- `app-views-newest`: beside its chat a view shows what its app answered last. While the person is working in it, it stays as it is and offers "Show it".
- `app-views-window`: a window stands above every page and stays when the page changes. It is pulled at its head, sized at its corner (both also with the arrow keys), folds to its head, and comes to the front with a click. It is always wholly in sight and above the message box.
- `app-views-large`: "Full screen" covers the page from wherever the view stands; "Exit full screen", Escape and Back make it small again.
- `app-views-give`: "Give it to another chat…" asks which chat gets the view, with a search and "A new chat". From then on what it says goes to that chat, and what it told the AI for the next message goes along. "Take it out of this chat" puts it on the dashboard without a chat, with "Undo". A view without a chat asks who should hear it as soon as it says something.
- `app-views-open`: "Open a view" shows every view of every app as a large tile with its name, what it is for and what it can show, and how many there are ("6 views · 4 apps"). The ones opened last come first, then those of starred apps. Every app has its own heading and the name and picture it has on the page Apps; where there is room, apps with few views stand side by side. The three that come with FLUJO are "Files and folders", "Browser window" and "Terminal" in the language of the person; they say in one sentence what they are for and have buttons of their own, so nothing else is offered for them. The search also finds the words of their tools. A press opens the view with what it usually shows; a button on the tile chooses something else, and when a tool needs to know something, its fields come first ("Open without" skips them). An app that is added or gets ready meanwhile appears by itself. An app that does not answer says so, and its views come as soon as it is connected; "Look again" asks all apps anew. It opens from the "+" beside "Dashboard" in the left column of every page, from the dashboard, from the "+" below the message box and from the "+" behind the tabs beside a chat. The view then stands where it was opened from: beside the chat, as a tile, or in a window on any other page.
- `app-views-dashboard`: "Dashboard" in the left column keeps views as tiles over the whole width. A tile is pulled at its head and sized at its corner, or with the arrow keys, or with "Wider", "Narrower", "Higher" and "Lower" in its menu. Buttons in its head run the tools that feed it. Below the tiles stand all views of all apps. "Take it off the dashboard" has "Undo". Each person has one in every workspace; it is kept on the server, so every browser shows the same one, and a change shows in the others at once.
- `app-views-follow`: a view has the colors and the language chosen in FLUJO, also when they change while it is open. While the browser opens, its view says so, and after some seconds also that it is downloaded the first time.
- `app-views-app-away`: when the app of a tile is switched off, deleted, may not show views or needs a new sign-in, the tile says so with the way to put it right. The tile stays and goes on when the app is back.
- `app-views-phone`: on a phone a view has the whole screen, with the others as tabs at the top and "Back". A row below the head of the chat ("2 views open"), or at the bottom of other pages, leads to them. The dashboard shows one tile below the other.
- `app-views-reload`: after a reload the views stand where they stood and show the same. A tool that only reads is asked again; one that changes something never is.
- `app-views-rest`: when many views are open, the ones nobody has seen for the longest time rest, and begin again when somebody looks at them.

## How to get to it (user POV)

- Choose "Dashboard" in the left column (`data-tour="nav-dashboard"`), or the "+" beside it from any page.
- Press "Open" on the card of an app in a chat.
- Choose "Open a view" under "+" below the message box.
- Open an app in Apps and press "Look" under "Views". The view opens there and comes into sight.
- Open `http://127.0.0.1:<port>/dashboard` directly.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. Its built-in apps "Files", "Commands" and "Browser" bring a view each: "Files and folders", "Terminal" and "Browser window".

- **Open the page**: `node scripts/flujo-drive.mjs open /dashboard` → heading "Dashboard".
- **Open a view on the dashboard, size it and take it off**: `node scripts/flujo-drive.mjs steps /dashboard --file docs/feature-map/steps/app-views-dashboard.json` → an empty dashboard says what it is for; the file browser opens as a tile, gets wider, is still there after a reload, and comes back with "Undo".
- **Open a view from any page**: `node scripts/flujo-drive.mjs steps /docs --file docs/feature-map/steps/app-views-from-every-page.json` → "+" in the left column opens "Open a view", and the file browser stands in a window that stays on the next page.
- **Every place, in three browsers** (needs a production build and a folder with the browsers): `npx playwright test -c playwright.features.config.mjs app-views` with `FEATURE_BROWSER_APP_DIR` set to the folder of the build. It brings its own app and AI, and counts clicks in the app to see that it goes on.
- **Proof**: a screenshot of the dashboard with two tiles, and one of a chat with a view at its right.

## Gotchas

- Safari cannot move a page alive. There a view begins again with the same result when it is put elsewhere.
- A view from the talk always shows that one answer. Beside the chat it follows the newest one.
- What an app opened in a chat, such as a terminal, stays with that chat also when its view is given to another one.
- The size a side has on this device is not part of the dashboard: another computer has its own.
