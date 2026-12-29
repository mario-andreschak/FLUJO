# Changelog

## [3.52.0] — 2026-12-28

**FLUJO looks and feels new.** Every page is one calm list with the details beside it. You write first and set things up later. Work goes on while you are away, nothing asks "Are you sure?", and nearly everything can be undone.

**Please update.** This version closes a security gap. It also works with Gemini through Antigravity 1.6.4 again, which Google released on December 24 and which FLUJO 3.51.4 refuses.

### What is new for you

- Write first, choose later: the start page is one question and one box. A chat can change its AI, agent, apps and folder at any time.
- Chats go on by themselves after a restart, an update, a lost connection or a busy AI, and say so in one line.
- Everything that waits for you stands under "Needs you", from all your computers. Questions wait for days if they have to.
- Delete, rename and overwrite anything, also while it is in use. "Undo" is there at once, and deleted things can be brought back for 30 days.
- Agents are built from your own words. They keep every earlier version, remember what you tell them to, and can be tried right beside their steps.
- An app is added with one field, says in words how it is doing, and is updated without cutting off work that is running.
- An AI that runs on your own computer: FLUJO offers one that fits its memory and loads it with one click.
- "Machines" shows all your computers. Use their AIs, agents and apps here, keep them up to date with this one, and take back what another one changed.
- FLUJO on your phone: put it on the home screen, hear when a chat needs you, and answer from there.
- A meeting is a chat with several AIs. An AI team shows who does what, and you can change its tasks while it works.
- Automations never lose a start, say in plain words what went wrong, and know more times, such as the last day of a month.
- "Usage" shows what is left of each plan and what was spent, by AI, agent, app and automation.
- Several people can use one FLUJO, each with private work and with shared workspaces.
- Bring in your chats from ChatGPT, Claude, Claude Code and Codex, and go on with them.
- FLUJO renews itself with one click, and one more brings back the version before.

### Before you update

1. **Make a backup**: Settings, "Backup & restore", "Create backup". The backup of 3.51.4 leaves out saved keys. If you want everything, close FLUJO and copy its data folder as well.
2. **Let chats that are working finish.** Closing 3.51.4 ends their work once. From this version on they go on by themselves.
3. **In Docker**, an older container keeps some things for itself, also the list of people who sign in. Take them along first, with the steps under [Keep what is in an older container](https://github.com/mario-andreschak/FLUJO/blob/main/docs/start-here/docker.md#keep-what-is-in-an-older-container).

   If only the list of people matters to you, two lines are enough. Use them only when people sign in to your FLUJO. Before the update:

   ```bash
   docker compose exec flujo sh -c "cp -a /app/data/accounts /app/data/workspaces/.kept-accounts && touch /app/data/workspaces/.sign-in.json"
   ```

   After the update:

   ```bash
   docker compose exec flujo mv /app/data/workspaces/.kept-accounts /app/data/accounts
   ```

   In between, FLUJO says that the list of people is missing, and nobody can sign in.
4. **Several linked computers: update all of them together.** Only then does "Needs you" show what waits on the others, meetings open there with everything prepared, and a call that got lost between two computers is noticed after about two minutes instead of an hour.

### How to update

- **Desktop app**: it renews itself.
- **Windows setup**: run the newest [flujo-setup.exe](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-setup.exe).
- **npx**: `npx flujo-ai@latest`
- **Installed with npm**: close FLUJO, then `npm install -g flujo-ai@latest`
- **Docker**: the steps above, then `docker compose pull` and `docker compose up --detach`. If you build it yourself: `git pull --ff-only` and `docker compose up --build --detach`.
- **Git copy**: `git pull --ff-only`, `npm ci`, `npm run build`

From this version on, one click on "Renew now" is enough, except in Docker.

The first start can take up to a minute longer, once, where agents with memory did very much work. The browser that agents use gets a new version: about 480 MB on Windows, 310 to 360 MB on Mac and Linux, downloaded once in the background. An agent that needs the browser meanwhile waits for it.

### In detail

#### Chats

- The message box is never locked. Write while an answer is still running, while the chat loads, or without a connection. Every message goes out once and to the right chat, also a message whose upload was interrupted.
- All your chats stand at the left of every page: what needs you, what is working, and the rest by day. They get short names that say what they are about.
- What you read stays where it is. New answers, older messages, pictures and questions no longer move the page or throw you out of your place.
- A chat can be as long as you like. It opens at its end at once, saves quickly, and survives a crash.
- Two windows on one chat no longer erase each other's words.
- The search finds everything that was ever said, also in very long chats, and shows the sentence.
- A corrected message stays in its chat. Two small arrows lead to the earlier versions with their answers.
- Three choices for when a chat asks you: "Ask first", "Ask when it matters" and "Don't ask". What you allowed for good can be taken back. When you refuse something and write why, the AI follows what you wrote.
- Cards and steps say in plain words what a tool does, in which app and on which computer.
- After "Answer again" one line says that the files of the earlier answer are still changed, with "Undo".
- Ask another AI for a second opinion without leaving the chat, also one on another of your computers.
- Everything about a chat is in one panel, "Details": progress, files, apps, every step, cost, and a way back to any earlier point.
- Files and texts of any size. The AI reads the rest of a long text by itself.
- Files stay with their chat. They come along when you correct a message, ask again, go back or continue in a new chat, also when you delete the first chat later. A message with a long document can be corrected like any other.
- Files that a helper, a meeting, a team or an automation changed for a chat stand in that chat, and come back from there. Read-only files come back too.
- A waiting message keeps the skills you chose for it, and `/goal` takes your files along.
- Keys people know: Escape stops the answer, the up arrow brings back your last message, Ctrl+K opens the search, "?" shows all keys.

#### Work goes on without you

- Close FLUJO, update it, lose the internet, let the computer sleep: the chat goes on where it was. FLUJO never repeats something that may have reached somebody outside. In a chat that asks, it asks "Did it happen?" first.
- An answer that breaks off in the middle is noticed and asked for again. Before, half an answer could look finished.
- When the plan of an AI is used up, the chat says when it goes on, and does. Or let another AI take over with one click, or choose one that steps in by itself.
- The goal of a chat stays when you correct a message, ask again or go back. It rests while the chat is deleted and goes on when you bring the chat back.
- What a helper in the background found out always reaches its chat, also when the chat had already answered or FLUJO started again in between. "Stop" reaches everything that works in the background, and one helper can be stopped by itself.
- The computer stays awake while agents work and sleeps as usual afterwards. You choose: when plugged in, always or never.
- No hidden limits end your work any more. A busy AI is asked again until it answers, long jobs may take as long as they take, and the chat says since when it waits and for what.
- Stop really stops, at once, together with everything that was started.
- A full disk loses nothing. Questions, results and settings wait until there is room, and FLUJO says so.
- After some days away, Start says in one line what happened since your last visit.

#### Agents

- One page for all agents, with and without memory. Say what the agent should do, and an AI builds it. There is no Save button; "Undo" and "Versions" bring back what was there.
- The steps of an agent read like a recipe. The map is one click away.
- "Try it" opens a chat right beside the steps.
- Agents with hundreds of steps run through. What a step saved is still there for the steps after it when you correct a message, answer again or go back.
- "Improve" takes real questions from your last chats, tests an agent with them and suggests a better version. You decide, and the old one stays.
- Ask an agent with memory to remember something, and it does at once, with "Undo". What it noted by itself still asks you. Notes nobody confirms fade by themselves, and what was forgotten can be brought back.
- Agents with memory can be changed while they work, and everything they did stays readable.
- Rename an agent, and its chats, the list and the search carry the new name at once.
- An agent with memory that asked you something goes on with your other chats, its tasks and its automations meanwhile. It takes your answer at any time, also while it works on something else or is turned off.
- What an agent with memory has learned can go into its template: every agent made from it afterwards begins with it.
- Delete an agent, an app or an AI even while something uses it. Running chats finish or say what is missing, with "Bring it back" and "Choose another".

#### Automations

- One page with a list, a day and a map. Each row says when it starts next and how it went last time.
- New automations never lose a start: it waits in line, also while FLUJO is closed. A start that was left out says why, with "Run it now".
- An automation that asks you something asks once.
- An automation that starts another one no longer holds up all the others.
- Changes in folders, websites and apps are all noticed, also when hundreds come at once, and none is thrown away after a failed run.
- One automation can start another one, also when an agent with memory does the work.
- When the folder, the app or the agent of an automation is gone, it says so, and is fine again as soon as you bring it back.
- "Last runs" follows every run while you look at it, from the start to your answer and the result.
- New times: once on a day, every other week, the last day or for example the second Tuesday of a month, every year.
- Every run is kept, with its whole answer and what it cost.

#### Apps and packages

- Adding an app is one field: say what you need, or paste an address, a GitHub link or a command.
- Each app says how it is doing: works, starts when used, sign in again, needs a key, or why it does not start.
- "Check its code first" also works for large projects, takes up to a quarter of an hour, and names what it could not read.
- An update waits until running calls are done. "Do not wait" goes on without them. If an update fails, the version before is back.
- What you typed for an app stays until you save it, also when you look at another app meanwhile. The result of "Check its code first" stays too.
- Rename an app at any time: chats, agents, packages, its sign-in and its updates still find it. A chat that has a whole app also gets what the app learns later.
- Choose whether agents may use the browser or look at your screen: always, or after asking.
- Packages ask for missing keys, can be updated, and come back from "Recently deleted" as a whole.
- Views of apps also work on your phone in the home network.

#### AI models and Usage

- One list of all your AIs: whose plan each one uses, what is left of it and until when. "Signed out" comes with the button that repairs it.
- The first chat connects an AI without sending you to a terminal. FLUJO finds sign-ins that are on your computer already, and one click uses them. There is also a way for people who pay for no AI.
- A large AI on your own computer may keep as much in mind as the memory has room for, and never less than 200,000 tokens.
- "Test it" always ends with an answer you can use, also when an AI never replies.
- FLUJO chooses the first AI that can answer in chats by itself, also after you deleted all earlier ones or brought back a backup. When a shared key is gone, the AIs that used it say so.
- A saved key stays with the service it was entered for. When you change the address of an AI, FLUJO asks for the key again.
- "Spending per month" tells you after an amount you choose. Nothing stops, unless you want automations to rest then.
- Gemini through your Google sign-in sees the pictures of a chat, the pages of a PDF and the pictures an app returns. Until now it refused every message with a file.

#### Several people

- An administrator can turn on sign-in. Other people open FLUJO from their own computer with the address under Settings, "Who can open FLUJO". Sign-in stays on until somebody turns it off.
- Each person has a private workspace, and a team can share a whole workspace.
- Two people may edit the same agent, AI or app. Changes to different fields are put together; the last save counts for the same field, and the earlier value stays under "Versions".
- When several people write in one chat, one meeting or to one team, each message works with the rights of whoever wrote it.
- An automation works with the rights of the person who set it up. When that person is gone, it says so, and somebody else can take it over.
- Apps that reach every file of the computer work for people who may use the computer. An admin can open one for everybody with one switch.
- A secret shared value goes only where somebody who may see keys agreed to.

#### Several computers

- "Machines" is one list of all your computers and all teams at work, with a map beside it.
- Keep another computer up to date with this one: AIs, apps, agents and settings go over by themselves. What was changed there is never replaced without your word.
- See what another computer changed here, and take back exactly what you saw with one click.
- At home, the connection between your computers is encrypted, without setting up anything.
- An AI on another of your computers works in your chat with the tools of both, and each step says where it ran.
- Disconnect a computer, and work stops on both sides at once. Give it another name, and its AIs and agents carry it everywhere.
- Every invitation works until it is used or its 15 minutes are over.

#### Teams and meetings

- Change the task of a team while it works: its text, who has it, or take it back. A team can have as many members as you add.
- A team really runs the tests of its tasks. If one fails, the work goes back to whoever did it.
- A meeting is a chat now. One sentence and two members are enough, and as many as you like can take part, also from your other computers.
- Everyone in a meeting, and an AI you ask for a second opinion, can read the files you sent, also after a restart. Go on with a second opinion as a meeting, and your agent keeps its seat and its working folder.
- A team you start in a meeting asks for your permission in that meeting, and its files open there.
- A meeting or a team that waits for you goes on the moment you answer, also when FLUJO was started again in between.

#### On your phone

- "Use FLUJO on your phone" in Help shows a code to scan and the steps for iPhone and Android.
- The phone hears when a chat needs you, is finished, or could not go on. The messages are sealed on your computer: Google, Apple and Mozilla only carry them.
- Messages need an address that begins with https. [The guide](https://github.com/mario-andreschak/FLUJO/blob/main/docs/features/phone.md) shows one way.

#### Settings, help and look

- Settings has six groups and one search, and saves by itself.
- Help answers questions in a chat. "Report a problem" asks one thing: what went wrong.
- A ticket that an agent leaves you, or that you write yourself, stands on Start under "Needs you". What you typed for a new one is still there when you open the form again.
- Light or dark like your computer. Every page has the same frame, names are never cut without a way to read them, and everything works on a small phone.
- FLUJO speaks your language in many more places, also in its own error reports.
- Two things may have the same name.

#### Updates, backups and speed

- Backups of any size, made while you go on working. After an interruption they go on by themselves.
- After you brought back a backup, its result and "Undo" stay on the page.
- The Windows uninstaller says "FLUJO has been uninstalled" only once it is true.
- A new Docker installation starts with a new or empty data folder, and opens again with the same data after every stop.
- Pages open at once, also with thousands of chats and right after a start.
- When nothing happens, FLUJO does nothing: no disk noise, no battery drain. On Windows, a protected FLUJO answers much faster.

### What behaves in a new way

- **New installations begin with "Ask when it matters."** Whoever has chats already keeps what they had.
- **Deleting works at once.** There is no list of replacements to fill in first. What needs another agent or app afterwards says so.
- **Automations made before keep their rule.** If yours was set to leave out a start while it is still working, it goes on doing that, because FLUJO cannot know whether you chose it on purpose. To change it: open the automation, "Edit", "When it is still working", "Wait, then start".
- **An automation that holds back all others** does so again after an approval, also with an agent with memory. Before, others started beside it.
- **Two rare ways to write a timetable** now mean what they say: `SUN-SUN` starts on Sundays only, and `*,1` as the day together with a weekday starts on that weekday only. Before, both started every day.
- **Notes of agents with memory that nobody confirmed in time** move to "Forgotten" at the first start, all at once. "Bring back" on the page of the agent, under "Memory", returns one or several.
- **Searching for "automation" in the chats** finds what was said, no longer the kind of chat. For that, use the menu above the chat list, "Filter and group…", "Started by".
- **A picture from a website in an answer** is loaded once you press "Show picture". Pictures that an AI or a tool made appear at once, as before.
- **Values shared by all apps**: an app that runs protected, or as a trusted app on this computer, no longer gets such a value filled into an address of its content or a field of its prompts. Write the value itself there.
- **Several people**: whoever turns on sign-in begins with new choices once, and things you have seen already may show as new again.
- **Pages have new names.** Connected Apps is "Apps", AI Setup is "AI models", Statistics is "Usage", Fleet is "Machines". Personas, Roles, Packages and Harness Lab are part of "Agents", Waves is the day plan and the map of "Automations". Old links and bookmarks lead to the right place.
- **A team test that waited for an OK** or had been refused asks once more after the update.
- **`flujo` on Mac and Linux** opens the right page for another port once the install script has run again.

#### For people who use FLUJO from their own programs

- **If a website uses your FLUJO**, press "Allow" once after the update: Settings, "Privacy and access", "Websites that may use FLUJO". The same goes for a browser extension and a desktop program with a page of its own. Command lines, other programs and pages on this computer (`http://localhost`) need nothing. Where people sign in or FLUJO uses keys, a website sends a key instead.
- `GET /v1/models/{id}` works, every error under `/v1` comes in the form of the API it belongs to, and the response header `x-flujo-ignored-settings` names what a request asked for in vain.
- `max_tokens`, `stop_sequences`, demanded tools and PDF files work with every AI.
- A chat that waits for the program that asked says so, and no longer asks you.
- Deleting an agent, app, AI model or package that is in use succeeds at once. Before, it was refused (409). `POST /api/deletions` gives each reason as `{ error, code }`.
- Second opinions, meetings and outside agents can be reached from other programs, and tools that programs bring along (a command line, a text editor, control of a computer) work with every AI.

### Going back to 3.51.4

You can go back, and your AIs, apps, agents, automations, values, chats, files, keys and settings are still there, also the settings you changed in the new version. A FLUJO with a password opens with the same password. If you want to stay with the older version, use the backup you made before.

Some things are missing or different in 3.51.4 once the new version has run. Nothing of it is lost: all of it is back as soon as you start the new version again, also what you wrote in 3.51.4 in between.

- **Agents with memory do not work there** as soon as one of them has worked in the new version. They stand in the list, but their page says "Failed to read Persona.", also for one that never worked. They do not answer a message; the answer comes when the new version runs again. Where people sign in, messages and tasks for them end with an error.
- **Chats that began with "Ask when it matters"** ask before everything there.
- **A message that waits in line** in a chat is not shown there. The new version sends it when it runs again.
- **Going back in a chat**: messages you took back in the new version are visible again there.
- **Meetings** in which an AI takes part directly, and second opinions, are not in the list there. Meetings of agents are.
- **AI teams**: a task you changed shows its first text again. Results are complete. Let teams finish before you go back.
- **Usage** shows only the current day, and "Model turns" lists the requests of the new version but cannot open them.
- **Who answers**: a change that still waits for the next answer is not shown, and a chat with an agent changed only for this chat looks like one with its own copy.
- **Deleted chats and agents** stay deleted there, and 3.51.4 has no list to bring them back. The new version still has them under "Recently deleted" afterwards. A deleted workspace is visible again there, and its automations can run.
- **Where people sign in**, everybody signs in once more after going back.

**In Docker** keep the new `docker-compose.yml` when you go back, and change only the line `build: .` to `image: ghcr.io/mario-andreschak/flujo:3.51.4`. Then run `docker compose up --detach`. With the older file, 3.51.4 does not find what belongs to FLUJO as a whole, such as the list of people who sign in and the links to your other machines, and starts without sign-in. With the new file all of it is there again.

Never run 3.51.4 and the new version at the same time on the same data. Close the old one first, and use one FLUJO for one data folder.

## 3.48.5 to 3.51.4

### Changes you may notice since 3.48.4

Most flows behave as before. Three things changed on purpose, in 3.48.5 and 3.48.6:

- A step can only use its own tools. A model that called a tool only an earlier step offered could run it. It now gets an error back and the run goes on. If a flow relied on this, connect the tool to the step that uses it.
- A real tool call in a Static node now follows Require Tool Approval. With approval on it waits for a person, where it used to run at once. With approval off nothing changes. An automation set to fail when approval is needed now fails at such a node, and one set to run tools automatically runs as before.
- Conditions can now sit on edges that leave a Start or a Static node. A flow with such a condition goes back to its Start node on every message. Existing flows are not affected, because these conditions were refused before.

### Antigravity

- Use your Google sign-in only the way Google allows (#1478). An Antigravity model without an API key runs on the Google sign-in of the computer's `agy`, and [Google's terms](https://antigravity.google/terms/) can suspend Antigravity access when other software uses that sign-in as a model or several people share it. Google's appeal form says a second violation is permanent. A Gemini API key on the model is not limited by any of this.
  - Other apps no longer get such a model, also not through a flow: `/v1/chat/completions` answers `model-<name>`, `policy/<name>` and `flow-<name>` requests from other apps with 403 `antigravity_sign_in_not_for_outside_apps` before `agy` starts, `/v1/models` leaves the model out, fallback policies skip it for outside apps, and MCP sampling refuses it. Your own flows and chats keep using it, and so do flows that another program calls as a tool through `/mcp-flows`.
  - With several people on one FLUJO, only the first admin may use it, and automatic work only in that admin's own workspace. Everyone else adds a model with their own Gemini API key, for example a copy of this one.
  - At most four Antigravity runs use the sign-in at once, sub-flows included: a sub-flow uses the place of the run that started it. More wait their turn, and the chat shows "Waiting for a free Antigravity run on this Google account".
  - When Google suspends the account, the error shows Google's own message, the appeal form and what to do, and FLUJO starts no more runs with the sign-in, also not from schedules, until Test model works again or FLUJO restarts. The model editor shows the same reason instead of a general hint.
  - The model editor no longer starts `agy` every minute to reload the model list; it loads the list when it opens and with "Reload models".
  - The unused `packages/antigravity-cli` wrapper is gone; FLUJO runs Google's own `agy`.
- Sign in to Google for Antigravity right inside FLUJO, and let `agy` keep the sign-in itself (#1478). FLUJO no longer copies `agy`'s sign-in file for each run, or reads it at all. In AI Setup, the new **Google sign-in for Antigravity** box (in the wizard and in the form of a model without an API key) shows whether Antigravity on this computer is signed in, and offers **Sign in with Google**: FLUJO starts Google's own sign-in in `agy`, shows Google's link, and passes the code you paste back to `agy`. **Sign out** uses `agy`'s own sign-out, and is also there when Google wants a plan or a verification or has suspended the account, so you can switch to another Google account. Signing in or out first stops Antigravity chats and flows still running on the sign-in, within 2 minutes. There is nothing to run in a terminal and no "I completed sign-in" box anymore. With several people on FLUJO, only the first admin may sign in or out. See [Signing in to Google](docs/features/models/antigravity-runtime.md#signing-in-to-google).
- Talk to `agy` the way Google offers for other apps: `agy acp` (the Agent Client Protocol), as T3 Code does, instead of starting a new `agy` for every model turn. One `agy` per Google sign-in or Gemini key keeps running while it is used and stops ten minutes after its last conversation; each open conversation gets its own worker (about 150 MB of memory each in our tests), as many as this computer's memory allows. A second message during a turn now steers the running turn instead of starting it over, and Stop no longer has to end `agy`.
  - FLUJO needs `agy` 1.5.22 or newer now. It updates an older 1.x once with Google's own installer; otherwise Test model says to run `agy update`. That is the same `agy` you use in a terminal. With `AGY_CLI_DISABLE_AUTO_UPDATE=true` or `FLUJO_ANTIGRAVITY_AUTO_UPDATE=0`, FLUJO never updates it.
  - `agy` has no setting against opening a browser: on a desktop that is not signed in, a sign-in check can open Google's sign-in page there by itself. FLUJO waits at most 30 seconds for it, then says "not signed in" and does not start `agy` again until you act.
  - The first turn of each existing Antigravity conversation sends the whole conversation once; later turns send only the new messages again.
  - FLUJO names itself to `agy` as FLUJO and turns `agy`'s usage reporting off.
  - `/v1/messages` and `/v1/responses` refuse such a model for other apps the same way `/v1/chat/completions` does.
  - The `ANTIGRAVITY_CLI_HOME` setting is gone.

### Speed

- Optional: answer faster with remote MCP servers. In one flow turn FLUJO asked each MCP server for its tool list several times and for its resource lists once per model call: five requests for a plain answer and eleven for a turn with one tool call. Turn on Settings > Experimental > Reuse MCP tool lists (or set `FLUJO_MCP_LIST_CACHE=1`) to keep these lists between requests. Only servers that announce changes to their lists are affected; a list is refreshed when the server announces a change, after a reconnect, and at the latest after 60 seconds. With a server that answers in 50 ms, a turn became about 180 ms faster, and a turn with a tool call about 360 ms faster. Off by default.
- Optional: answer faster with a Claude subscription model. Each request started a new Claude Code process, and on a Windows test machine that start took about 1.6 seconds before the model was even asked. Turn on Settings > Experimental > Keep a Claude process ready (or set `FLUJO_CLAUDE_WARM_PROCESS=1`): after a request, FLUJO starts the next process in the background, and the next request with the same model, instructions, tools and account uses it. The answer also no longer waits about 0.7 seconds for the used process to shut down. Each prepared process answers one request only, so nothing carries over between conversations, owners or workspaces. A prepared process waits at most 10 minutes and uses about 250 MB of memory. In this mode Claude Code also leaves out the account's claude.ai connectors, which FLUJO never lets the model use, so every request offers the model only FLUJO's tools. Turns that resume a stored Claude session still start their own process. Off by default.
- Answer flow turns faster. Before every save during a turn, FLUJO registered the save with two lock files on disk so that a backup or restore could wait for it. A turn makes about 26 saves, and on Windows these registrations took most of FLUJO's own time per turn. One registration now covers saves that follow each other closely. Backups and restores still wait for every save, and new saves stop joining as soon as one waits. `FLUJO_WRITER_LEASE_IDLE_MS=0` restores one registration per save.

### MCP servers

- Keep FLUJO's own `flujo` tools working after FLUJO starts on another port. FLUJO saved its address with each built-in server the first time it set one up, so on a new port every chat that used the `flujo` server stopped within seconds with "Failed to list tools for MCP server 'flujo': fetch failed". Built-in servers now get the address FLUJO runs on each time they start, and an old saved address is removed at the next start. An address you entered yourself that is not on this computer is kept.
- Stop starting a new process over and over for a server that prints a line on stdout that is not an MCP message, such as an ordinary log line. FLUJO treated that line as a lost connection, forgot the server without stopping it and started another one every few seconds, so the processes piled up. The server now stays connected and the line goes to its log. When a connection really fails, FLUJO stops the old process before it starts a new one.

### Tool approval

- Show Approve and Reject again when you open a chat that is waiting for a decision. After a reload, a restart or coming back to the chat later, the buttons were gone and the only way out was to stop the run. `GET /v1/chat/conversations/{id}` now includes `pendingToolCalls` while a run waits.

### Starting FLUJO

- Keep starting when a data folder is opened by a different FLUJO installation. A copied built-in server links to the dependencies of the installation that first made it, so a second installation on the same data, such as `npx flujo-ai` beside a global install or a moved folder, stopped with "The copied package dependency link is invalid" and started no tools at all. FLUJO now updates its own link. Your edits to those servers stay, and a link in a package FLUJO did not copy is still left alone.

### Model access

- Connect to MartLLM (formerly UberLLM), a paid service with many models behind one key. Choose MartLLM under Routers & gateways in the manual form. FLUJO fills in `https://api.martllm.com/v1`, suggests model names from MartLLM's list and still recognises old `uberllm.dev` addresses (#1394). See [Connect a model](docs/features/models/connecting.md#martllm).
- Let a workspace switch off the ways to reach a model without a flow, under Settings > Model access. Direct model calls on the `/v1` API and Quick Chat can each be turned off. Quick Chat includes Ask FLUJO, the Flow Generator and existing Quick Chat conversations. Both stay on by default.
- Keep the answer of a Claude subscription model that writes it in the same turn in which it hands off to the Finish node. FLUJO stopped reading as soon as the hand-off was reported, so the answer could come back empty although the model had written one and its output tokens were counted (#1412).
- Fail the run again when a model behind the Antigravity CLI asks for a subagent. Newer CLI releases report that request as a step of type `subagent` instead of `tool`, so FLUJO returned the model's next answer as a normal completion, while it fails the run for every other native tool request. Nothing ran in that case, because the CLI refused the step itself (#1416).

### Harness Lab

- Compare models or flows on the same examples with fixed checks. A comparison run needs no proposing or judging model, takes up to 200 examples, and can check which tools were called. Tools do not run during it. There is an API for it, and no page yet.

### Flow steps

- Add model decisions. A Static node can have a model, often a small and cheap one, answer one typed question about a message: one of several options, yes or no, or a level on a scale. The answer goes into a run variable with probability and reason, stays out of the conversation, and rules or edges act on it. The flow sets what happens when the model gives no usable answer. The question has the shape decision models use, so such models can be added as a provider later.
- Add decision rules. A Static node can hold an ordered list of rules, and the first that applies decides the outcome, sets variables and limits which connected tools later model steps may use. No model takes part, and a condition can demand that a value came from a person, a tool or a rule rather than a model. A human gate can save its answer for this. `/v1/chat/completions` reports the decisions in `flujo_decisions`. If no rule applies, the run stops with an error.
- Make Static nodes follow the same approval as model steps. A real tool call in a Static node now waits when Require Tool Approval is on or when the node's rules cover it, where it used to run at once. Static nodes can also branch on a tool result with no model: an edge condition can test a run variable, read into its JSON, and compare numbers.
- Show and limit which models a flow can reach. `GET /api/flow/{id}/models` lists the models a flow can send data to, including subflows and fallback policy members. A flow can name its `allowedModels`, and any other model stops the run before a request goes out, even if a step's model is changed later. Responses to `/v1/chat/completions` now include `flujo_models`, the models a turn used.
- Let a flow wait for a person. A Static node can stop a run until someone approves or rejects, with no tool involved or right before a real tool call. Such a run appears in the chat and the approval inbox like any tool approval, can be continued from outside, and survives a restart. A rejection stops the run unless the flow says to go on.
- Add a Human step. A flow can stop for a person to approve, fill in a few answers, or check and change a result such as a draft email, then go on with what the person sent. Add it with Add human step in the Easy view or Ask a person on the canvas. The chat shows a card with the question, the content and the deadline; scripts and phones can list and answer waiting steps with `/api/human-tasks`. A yes only counts for exactly what the person saw, the same answer sent twice is safe, and a changed text is kept next to the original. The wait is saved, holds nothing while it waits and survives a restart. It ends after 7 days by default, and a time-out never counts as a yes. Runs that are not saved, such as MCP flow tools, end at once with a clear message instead of waiting.
- Let a step require a person's approval for its tools. A step can name the tools that always need approval, or require it for every tool its server does not mark read-only. This holds even when nobody ticked Require Tool Approval and for automations set to run tools automatically, and read-only tools in the same step run without a click.
- Check a message before any model sees it. Conditions can now sit on edges that leave a Start or a Static node, and they can test the last user message. A flow with such a condition goes back to its Start node on every user turn, so a follow-up question in the same chat is checked like the first one.
- Hold a step's tool list when a tool is called, not only when it is offered. A model could call a tool that an earlier step of the same run had been offered, or one of FLUJO's built-in tools such as `todo` or `read_resource`, even though the current step did not offer it. Such a call now returns an error to the model and does not run.

### Projects

- Give each chat its own project folder. Add any folder as a project from the sidebar, then use the chip above the chat input to see its branch and uncommitted changes, switch or create a branch, or move the chat into a Git worktree of its own ([#1331](https://github.com/mario-andreschak/FLUJO/pull/1331), [#1332](https://github.com/mario-andreschak/FLUJO/pull/1332)).

### Dependencies

- Update `follow-redirects` and `joi` past their high-severity advisories, and bring the other dependencies up to date. Schedules now use `croner` 11: a job set inside a skipped daylight-saving hour runs right after the change, and repeating jobs keep running through a repeated hour.

### System instructions

- Stop adding "[System update] The system context changed…" messages to chats ([#1333](https://github.com/mario-andreschak/FLUJO/issues/1333)). When a step's instructions contained a live value (a `${resource:}` or `${kv:}` pill, or a date), every turn appended a copy of the entire instructions as a user message, which made chats slower and more expensive and showed fake user messages. A chat now keeps the instructions it started with until it is compacted; read live information through tools such as FLUJO MCP's conversation tools, or set the step to `per-turn` to render its instructions fresh every turn.

### Conversation persistence

- Persist live run events to the conversation log again as they happen ([#1319](https://github.com/mario-andreschak/FLUJO/issues/1319)). In production builds the live event tap could not resolve the in-memory conversation state and silently discarded every event, so streamed messages, tool calls and token usage were saved only at the end of a successful turn. Switching conversations hid a running turn, usage was missing, and cancelling a long Agent SDK turn lost all of its work. The same defect hid live state from mid-call cancellation checks and the todo and meeting tools.
- Stop failing finished runs with "Conversation publication refused: publication owner capacity is occupied". Every chat event was saved as its own queued write, and a fixed limit of 64 queued writes refused the rest, so a long agent turn that flushed many messages at once ended as an error after its work had completed. Events that arrive while an earlier one is still waiting are now saved together in one write, and the count limit is gone; queued writes remain bounded by their memory size.
- Let `/api/operations/status` answer on a localhost-only install without an owner login, like the rest of the local API. Network and Public exposure, and installs with an owner policy, still require owner authentication.
- Never lose a chat to a crash or a passing error. Closing the app, an update or an out-of-memory exit during a save used to leave a file behind that refused every later message in that chat with "an unfinished durable publication requires reconciliation", even after restart; a Windows antivirus lock or a brief full disk did the same until restart. Leftover save files are now reclaimed once their process is gone, a half-written line is kept on its own line, a failed append rolls back its own bytes and is retried, and a failure is reported once instead of blocking the conversation.
- Continue long and old conversations after a restart. Their first message no longer fails after a 5-second scan of the history, and the scan no longer freezes other chats while it runs.

### Runtime admission

- Keep chatting on machines with plenty of memory. A fixed 2 GiB process limit stopped every chat, save and input once a long-running server grew past it; the limit now scales with the machine (75% of usable memory, at least 2 GiB).
- Wait briefly instead of refusing when the server is momentarily busy: chat input waits for parsing capacity, a long-running chat no longer occupies one of 16 input slots, opening a conversation waits for a history-read slot, and the chat screen retries a busy or memory-pressured load before showing an error. Opening a large conversation needs far less free memory.

- Bound chat request bodies, JSON work, concurrent parsing and retained input before Flow/provider dispatch. Keep input capacity charged until background producers and terminal error persistence settle; return safe actionable errors and expire bounded IP quotas without resetting active rate windows.
- Bound simultaneous and waiting Flow submissions by process, workspace, conversation and retained input size. Refuse excess work with a retryable pressure error before cancellation registration or execution; preserve active, paused and recovery-owned conversations. Streaming clients receive admission errors before the stream starts, and operations status reports redacted pressure counters.
- Bound subflow item parsing, template expansion and durable plan preparation before child execution. Preserve pending tasks and existing invocation identities when a complete plan exceeds admission limits.
- Admit subflow output joins, framing and captures before materialization; retain completed child histories and pending joins on refusal. Promote each artifact once through four workers, preserve separate presentation on recovery, and reconcile durable fold/resource receipts before retrying effects or advancing the graph.
- Protect unresolved recovery records under cache pressure while allowing persisted, resolved terminal states to leave the cache. Include genuine foreign-realm plain objects and binary backing stores in payload estimates.

### Workspace startup

- Flush runtime lock records before publishing them, report the damaged lock path when owner data is unreadable, and retain the original startup failure for later requests. Preserve the bundled MCP runtime build helper when migrating legacy workspace data.

### Schedule recovery

- Keep saved schedules and pause status visible when a refresh fails, with a clear retry action. Confirm pause and delete changes before updating the display, recover from lost deletion responses, and release stalled requests after 30 seconds. Improve phone controls and localized recovery messages while retaining the calendar/day entry.

### Personas

- Delete an agent that a Persona, an automation or another agent still uses (#1389). Instead of only saying who uses it, "Delete agent" now asks what happens in each place: switch it to another agent, or take the agent away (a Persona without a Core Flow is paused, an automation is turned off, a step is emptied). Everything is switched first and the agent is deleted last, so nothing is left pointing at a missing agent. The MCP `delete_flow` tool takes `replace_with` for the same.
- Delete a Connected App that agents, Personas or automations still use (#1389). Deleting it used to go through at once and left them pointing at an app that was gone, which could stop a Persona's Flows area from loading. "Delete server" now asks what happens in each place: switch it to another app (agent steps and a Persona keep their tool choices), or take the app away (the steps are left without an app, the Persona loses it, the automation is turned off). Everything is switched first and the app is deleted last; if it stops part-way, deleting again asks only about what is left. A Persona that still names a deleted or turned-off app now shows that plainly instead of failing to load.
- Uninstall a package whose agents or Connected Apps are still used outside it (#1389). Uninstall used to delete them without checking. It now removes nothing until you choose, with the same choices, what each outside place uses instead; places inside the package need no choice.
- Keep first-start migration reports accurate after workspace-lock setup, distinguish directory moves from merges, and release the startup lock if snapshot admission fails.
- Check Role-derived Core and Behavior readiness before creation; preserve blocked drafts and provide setup/retry actions. Repair Core editor navigation, add specialist Behaviors after creation, and clarify History outcomes.
- Add an opt-in beginner browser journey with a local model/App fixture, queued-Task restart checks and configuration/privacy assertions. Let users dismiss the first-use telemetry notice without changing privacy preferences, so it no longer traps controls underneath it.
- Bind browser acceptance to a selected release commit, run and build; reject partial or mismatched journey reports and retain checksummed CI evidence for 90 days.
- Localize the default memory-maintenance Behavior heading and keep long History reset-filter labels readable alongside the filters.
- Translate untouched generated Persona Flow names and descriptions in setup and Behavior pickers while preserving custom content. Identify, group, filter and search Persona chats by the Persona, including drafts before their first run and conversations made with an earlier Core Flow.
- Keep keyboard focus on Persona Setup and Apps tabs instead of an App search field below the viewport. Align Portuguese and Chinese Role terminology with the Role library.
- Preserve keyboard focus after Memory corrections and show failed saves inside Memory and Task dialogs. Label Task dependencies and keep pending saves open. Reject corrections of replaced Memories; retain the owner's draft and require review of the current version before continuing.
- Translate concurrent Task-edit conflicts while retaining unsaved input and the original revision. Improve primary, gradient, supporting-text and status-label contrast across the four shared theme presets.
- Show default History filters and inherited Persona language explicitly. Wrap long settings choices and menus, correct section heading levels and singular blocker wording, and translate Role-change help consistently across seven languages.
- Keep failed App-tool and Role-sharing saves visible inside their dialogs, retain drafts and focus the error for keyboard users. Add descriptive, translated loading status messages for Persona surfaces and previews.
- Keep long Persona gallery names and actions within narrow screens, correct gallery/App-tool heading levels, and translate fixed-parameter controls and concurrent App-edit guidance in seven languages.
- Link Persona tabs to named, keyboard-focusable content panels. Reveal focused tabs within the narrow tab strip and keep navigation focus below the sticky header.
- Keep Skip to content focus and browser history aligned, so returning from Persona chat restores the Persona page instead of leaving Chat beneath its URL.
- Show translated chat loading statuses while a Persona conversation opens, without flashing new-conversation guidance or remounting the draft composer.
- Announce observed Task and goal state changes with their names and translated status across Persona areas, without moving focus or repeating unchanged refreshes. Bound simultaneous updates and avoid duplicate generic lifecycle announcements.
- Complete Persona translations in seven languages and improve narrow layouts, contrast, loading messages and dialog focus. Replace browser confirmations, retain failed-save drafts, localize generated History and default Role Behavior labels, correct Role page landmarks, and prevent translated navigation from overlapping workspace controls.
- Add a separate Persona recovery ZIP with integrity validation, private-data disclosure and restoration into a new disabled workspace. Model/App connections require reconnection; saved work does not resume automatically.
- Erase Persona-owned Flow copies/history, specialist-call payloads and private model archives during deletion; prevent stale writers from restoring erased data and protect Role versions referenced by historical work.
- Bound detailed specialist-call retention, improve complete 50k Memory recall, share conversation log counters across server bundles and strengthen runtime/recovery evidence. Run endurance with the production Role factory and verify its saved setup independently; preserve earlier generic-Core results with their limits. Personas remain experimental; see the audit and verification record for measured results and outstanding release gates.

### Subflow collaboration

- Connected subflows automatically offer inline calls, background launches, messages and waits. Remove the global subflow activation switches and the per-node callable-tool toggle; saved session scopes work without an additional gate.
- Let children send progress, questions and results to their parent while working. Keep a finishing parent available for its background children, and identify agent senders in chat and conversation previews.
- Fix detached child IDs, cancellation propagation, concurrent launch admission and late completion races. Keep communication scoped to the current parent/child run and workspace.
- Deliver steering during quiet Claude and Codex SDK turns, preserve pending input on delivery failures, and keep tool-call/result pairs intact. See [Subflow communication](docs/SUBFLOW_COMMUNICATION.md).

### Models

- Discover the context window of vLLM-served models: model listing now reads `max_model_len` when an OpenAI-compatible catalogue has no `context_length`.

## [3.46.1] — 2026-09-28

- Use the browser-facing host and protocol for MCP OAuth callbacks and completion redirects when FLUJO runs behind a Docker or TLS proxy.
- Reserve OAuth sign-in windows during the initiating click, retain detailed authentication errors, and keep failed sign-in details visible on the MCP server card.
- Preserve MCP servers added after a worker's initial snapshot restore when preparing its runtime after restart.
- Add regressions for manually entered client credentials, proxy callback origins, popup failures and worker restart configuration changes.

## [3.46.0] — 2026-09-16

### Security and reliability

- Upgrade Next.js to 16.3.5 and sharp to 0.35.4, and refresh affected transitive dependencies.
- Reject public DNS names that resemble private IPv6 addresses in Network mode.
- Fail model, registry, and secret environment-variable saves when encryption fails; retain previous values and never store an encryption-failure prefix followed by plaintext.
- Add versioned authenticated encryption and stronger new data keys while retaining legacy ciphertext compatibility.
- Preserve tracked edits and local commits during installer reruns; validate the target repository and update only by fast-forward.
- Pin new stable Windows bootstrappers to their release tag and commit; record channel/revision and refuse unsafe in-app updates before stopping the server.
- Honor explicit Windows installer shortcut/start choices, and stop updates when dependency installation, compilation, or artifact validation fails.
- Restore the package wizard's missing build endpoint in clean installations; a broad build-output ignore rule had excluded its route source.

Encryption migration: new writes use authenticated AES-256-GCM and a 32-byte random key. Existing ciphertext remains readable through a versioned keyring; re-entering and saving a secret gives it the new format, while an unchanged masked field may retain its original ciphertext. The public default password provides obfuscation only; configure a private password for storage protection. Historical plaintext failure records also require the explicit repair steps in the migration guide. Make a complete workspace backup before upgrading: older versions cannot read migrated v2 metadata, so downgrade requires restoring that backup. See the [encryption format and migration guide](src/utils/encryption/README.md).

### First-run experience and documentation

- Require and repair model bindings before tutorial execution, and show recovery when a tutorial run fails.
- Make the longer Stage 1 tutorial optional from Onboarding settings; skipping the introduction returns to setup instead of opening another tour.
- Distinguish saved AI configurations from tested connections; preserve corrected credentials on guided setup retries.
- Return manual model creation to its originating page without reopening the connection wizard.
- Show runtime installation guidance for the server's operating system and container mode.
- Add a complete first-conversation guide, missing model/MCP/flow guides, accurate privacy and maturity descriptions, and a generated HTTP route inventory.
- Count completed tests in verification, retire all nine test quarantines with fresh passing evidence, and require verification of the release commit and official repository before publication.

### Workspace and MCP runtime

- Keep the built-in MCP package source canonical while preserving workspace edits and sharing installed dependencies safely.
- Preserve workspace isolation through MCP migration, process startup and portable-worker transfer.
- Preserve cancelled Codex resume sessions without silently starting a fresh conversation.

Known limitation: Personas remain experimental. The full offline 28-day simulation completed all 560 activities and passed recovery, retention and learning checks, but one daily event-append p95 was 169.69 ms against a 150 ms limit. Twelve of thirteen criteria passed; overall endurance acceptance did not. This release does not claim indefinite unattended reliability. See the September 16 remediation record for validation scope and the original audit for the pre-fix findings.

## [3.45.2] — 2026-09-06

- Retry current-process identity lookup during cold Windows PowerShell startup, share concurrent lookup work, and cache successful results.
- Preserve Persona lock ownership/PID-reuse checks; invalid identity results fail closed.
- Report concise startup diagnostics without subprocess output or environment details.

Includes the capabilities and limitations of 3.45.1 below. [Release notes](https://github.com/mario-andreschak/FLUJO/releases/tag/v3.45.2) · [Changes](https://github.com/mario-andreschak/FLUJO/compare/v3.45.1...v3.45.2).

## [3.45.1] — 2026-09-06

- Add experimental persistent Personas, reusable Roles, durable memory, goal follow-up/recovery, and owner pause/continue/stop controls.
- Add portable authenticated cloud-worker execution, supported credential/dependency transfer, and native private discovery.
- Improve MCP credential storage, conversations, model connections, automation/meetings, corporate-network installation, and release argument handling.

Known limitation: this version's clean Windows startup test failed during process-identity initialization; 3.45.2 contains the fix. Personas and MCP Skills remain experimental. Controlled goal acceptance does not establish indefinite unattended reliability. Browser capture/recording exceptions remain tracked. Worker snapshots can contain transferable credentials and must be treated as secrets.

[Release notes](https://github.com/mario-andreschak/FLUJO/releases/tag/v3.45.1) · [Changes](https://github.com/mario-andreschak/FLUJO/compare/v3.45.0...v3.45.1). See [all earlier releases](https://github.com/mario-andreschak/FLUJO/releases) for version-specific history before these summaries.

## Earlier entries retained from the legacy changelog

The following previously unversioned entries predate the current stabilization work; their exact release attribution was not recorded here.

### Fixed
- Bash MCP now explicitly substitutes Windows PowerShell 5.1 only when an explicit `pwsh`
  request cannot find PowerShell 7, reporting the requested shell, effective shell, and reason (#314).
- Bash MCP preflights missing command heads (including pipeline stages) with locale-independent
  diagnostics and adds an exit-code hint for common executable-not-found failures (#314).
- Bash MCP ignores WSL relay launchers when resolving Git Bash and recognizes multi-letter switches
  for Windows file utilities without treating them as external POSIX paths (#314).
- Bash MCP now detects Windows slash switches per command segment, so `cd … && dir /b && rg …` and
  `echo dir /b` no longer report `/b` as a path outside the working roots, while genuine advisories
  (`echo /etc/passwd`, `dir /b && echo /etc/passwd`) are preserved. All seven calls reported in #314
  are pinned by the new `__tests__/mcp/bashIssue314.test.ts` regression suite (#314).
- OpenRouter multimodal chat models (e.g. `outputModalities: ["text","image"]`) were routed to the
  dedicated `/images` / `/videos` media endpoints and failed with a route-not-found error even for
  plain text turns (#370). Routing to the dedicated media route is now reserved for models that are
  media-only (image/video output without text), via a single shared `resolveOpenRouterMediaRoute`
  helper used by both execution and the model-card test.
- Static node `injectOnce` behaved as "once per *conversation*" instead of the documented "once per
  *run*": the injection marker was persisted on the shared run state and never reset, so an
  `injectOnce` node silently injected nothing from the second user turn onward (#381). The marker
  is now keyed by `(logicalRunId, nodeId)`, so a paused/resumed run still dedupes while every new
  user turn injects again; stale markers from earlier runs are pruned.
- Author-time validation no longer reports a hard `static-toolcall-invalid-json` error for static
  tool-call arguments that legitimately contain `${var:…}` / `${res:…}` placeholders in non-string
  positions (e.g. `{"n": ${var:COUNT}}`); such entries now raise the advisory
  `static-toolcall-unverifiable-json` warning instead and are parsed at run time (#381).

### Added
- Agents can now create guarded dashboard tickets for human review, with label pills, related conversation/flow links, a full searchable list with status/label filters, mark-as-done, multi-select and bulk deletion, fully localized in all seven UI languages; "Ask FLUJO" pre-fills the chat composer with a clearly delimited (untrusted) ticket excerpt, and the `/api/tickets` routes are local-only (#379).
- Experimental `experimental.subflowSessions` flag gating resumable Subflow child conversations, with FlowBuilder controls for `per-run` and `per-key` scopes. A Process handoff can now pass a stable `sessionKey`; reusing it appends the task as a follow-up turn to that finished child conversation while retaining its transcript (#363/#391).
- The model card "Test" dialog now shows which adapter/endpoint the flow engine actually resolves
  for a model (`Adapter used by flows`) and exercises that exact adapter, so a green test result now
  matches real chat behaviour.
- OpenRouter media adapter errors are now mapped to an actionable message naming the model and
  endpoint when a dedicated media route genuinely 404s.
- Static node re-entry semantics are now specified in
  [docs/features/flows/static-node.md](docs/features/flows/static-node.md#re-entry-semantics):
  append-on-every-traversal by default, `injectOnce` meaning once per logical run, the
  `(logicalRunId, nodeId)` dedupe key, use cases, edge cases and the validation-rule table (#381).
- New advisory validation rule `static-injectonce-without-loop`: `injectOnce` on a static node
  that is not on a control-flow cycle has no effect and is now flagged as a warning (#381).

## [0.1.3] - 2025-04-07

### Added
- Handoff tools in flowbuilder for improved flow control
- Agent Tools tab in Process Node properties modal
- Message editing functionality in chat interface
- Background execution capabilities for improved performance
- FlujoChatMessage Type for better internal message handling
- Debugging capabilities with step-by-step execution (disabled until ready)
- DebuggerCanvas component for visualizing flow execution (disabled until ready)

### Fixed
- Timestamp validation and handling issues
- Improved error handling in flow execution
- Enhanced logging for better debugging
- Fixed issues with handoff tool generation in ProcessNode

### Changed
- Refactored ProcessNodePropertiesModal for better organization
- Updated UI styling for handoff tools
- Improved API response handling

## [0.1.2] - 2025-03-14

- Flowbuilder UI Rework
- React Re-Rendering Issues
- better stop_reason handling
- better chat experience

## [0.1.1] - Initial Release
