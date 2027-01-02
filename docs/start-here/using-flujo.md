# Everyday use

Start with a working model connection, then add the tools your task needs. The [Website Builder guide](../journeys/website-builder.md) puts these steps together.

## Connect an AI once

Open **AI models → Add an AI**. Use what was found on this computer, choose a service and sign in or enter its key, or take **Another provider or address**. Then choose **Test it** in the **⋯** menu before adding it to an agent. The one at the top of the list answers new chats.

Saved connections can be reused across agents and conversations. Folders and favorites help organize them. **When it cannot answer** chooses another AI that takes over at a limit or an outage; **First this, then that** does the same with a longer list. Neither restarts an answer that has begun or used an app.

[Connection choices](../features/models/connecting.md) · [Model settings](../features/models/settings.md) · [Fallback policies](../features/model-fallback-policies.md)

## Add a connected tool

Open **Apps → Add an app**. Say what you need, or paste an address, a GitHub link or a command. Review where it comes from and what it asks for, then press **Try** beside one harmless tool.

Connecting a server and getting a successful tool result are separate checks. Attach the connection to your agent's AI step and review the tools it makes available. **MCP** is the connection standard that lets FLUJO and compatible AI apps use these tools.

Some apps bring pages of their own, such as a board, a chart or a live browser. Press **Open** on the card of the app in a chat, then choose with **…** whether it stands beside the chat, in a window, or on your **Dashboard**.

[GitHub setup](../features/mcp/github-servers.md) · [Other connection methods](../features/mcp/overview.md) · [Views of your apps](../features/views-of-apps.md)

## Build, talk and inspect

Open **Agents → New agent**. Describe what it should do and let an AI build it, or start with an empty agent and write its steps yourself. Choose an AI for each step and add the apps it needs. Everything saves by itself; **Try it** opens a chat beside the steps. To talk to it later, use **Chat** in the list of agents, or open **New chat** and choose it below the text of the message box.

The **Map** shows the steps as boxes for branching, loops and handoffs, and an agent can ask another one for help. In a chat, **Ask first** makes the agent ask before each action, and **Details** shows its progress, files, steps and requests to the AI, and can hold the work before each step. You can edit messages, branch from any message, and add files, pictures or speech. In a **Meeting** several agents and AIs talk something over with you.

[Build flows](../features/flows/README.md) · [Run and debug](../features/flows/running-flows.md)

## Go on with chats from other apps

You worked with Claude Code, Codex, ChatGPT or Claude before? Open **More for the chat list → Bring in chats** and go on with those chats in FLUJO. FLUJO makes a copy and leaves the other app as it is.

[Bring in your chats](../features/bring-in-your-chats.md)

## Let several talk it over

Choose **New chat**, press the name of the AI in the message box, then **Meeting**. Two AIs take part already: write what it is about and press **Start the meeting**. **Add somebody** brings in agents, agents with memory, other AIs and those of your other machines; **More** says who leads and how they decide.

A meeting is a chat like any other. Everybody speaks once in a round, and you can write at any time, to **Everybody** or to one of them. Somebody who cannot answer does not hold the others up. **Details** shows who takes part, votes, small groups and your own notes, and changes them while the meeting runs. At the end, **One more round** goes on and **New meeting about this** begins the next one.

Find all of them with **More for the chat list → All meetings**. What they agree on is a discussion, not checked work.

## Schedule work after a manual run succeeds

Open **Automations** in the left column, then choose **New automation**. Say when it should start (at a set time, when files or a website change, when an app reports something or has something new, when another agent is done, or when another program asks for it), pick the agent and write the message it gets. **Run now** tries it, and **Last runs** shows how it went.

The FLUJO server must stay running. A browser tab does not have to stay open. Credentials, provider limits, failures or approval requests can still need your attention. **Last runs** shows why a run was missed or failed; a schedule is not a guarantee that a task succeeded.

If **Automations** cannot refresh, it keeps showing what it last knew and says so; **Try again** reads it anew. When FLUJO does not answer **Pause all**, the page says that the automations may still be running and offers to try again. A deleted automation comes back with **Undo**, or for 30 days from **Recently deleted**.

[Scheduled occurrence accounting](../engineering/design/scheduled-occurrences.md) · [Agents with memory](../journeys/persona.md)

## Let it work overnight

While something works, FLUJO keeps the computer from falling asleep by itself: a chat, an automation, a meeting, an AI
team, or work another machine asked this one for. The screen may turn off. About a minute after the last work ends, the
computer sleeps as usual. Work that only waits for you does not keep it awake.

Choose when this holds under **Settings → Running and limits → While agents work**: when plugged in (the default),
always, or never. Closing the lid or choosing sleep still puts the computer to sleep.

- Work that waits and goes on by itself within a day counts too, for example until the plan of its AI can be used again:
  a chat, a goal, a workflow of helpers or an AI team.
- Automations do not wake a sleeping computer. What was planned meanwhile runs once after waking.
- On Linux this needs a desktop with `gnome-session-inhibit`, `kde-inhibit` or `systemd-inhibit`; GNOME and KDE bring
  theirs along. A server and a container do not fall asleep by themselves, so FLUJO does nothing there.

When you close FLUJO, or it crashes, its agents go on where they were at the next start.
Only a step that may already have happened asks you first.
When FLUJO ends three times within an hour while a chat works on the same step, that chat does not go on by itself and
says so. **Try again** lets it go on.
When FLUJO itself does not react any more for three minutes, it is ended and starts again by itself.

## When something goes wrong

| What you see | Try this |
| --- | --- |
| "No AI chosen" or "This step needs an AI model." | Choose an AI model on the agent's AI step (it saves by itself) |
| Login, key or quota error | Edit and test the saved model; check provider access and allowance |
| Ollama unreachable | Start Ollama on the computer FLUJO runs on. For FLUJO in Docker see [Docker](docker.md#an-ai-that-runs-on-this-computer) |
| Connected tool fails | Test it directly; inspect its runtime, command, working directory and credentials |
| Agent answers without using the tool | Check that the correct tool is attached to its AI step; ask for a result from the actual source |
| App says a program (such as `git`, `python`, `uv`, or `node`) is missing | Install that program, then restart FLUJO so it finds the updated `PATH`; [proxy help](proxy.md) |
| "Verifying and migrating workspace data…" | Wait for the upgrade to finish; keep your data folder and read the error before trying a repair |

For support, include your install method, OS, version/revision and a redacted error in a [GitHub issue](https://github.com/mario-andreschak/FLUJO/issues) or [Discord](https://discord.gg/KPyrjTSSat). **Help → A report about this FLUJO, to send along → Create report** gathers versions, setup counts and error counts for you; it never holds names, content or keys, and FLUJO never sends it. Read it, then copy it into your message if you want.

[Start here](README.md)
