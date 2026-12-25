# Everyday use

Start with a working model connection, then add the tools your task needs. The [Website Builder guide](../journeys/website-builder.md) puts these steps together.

## Connect an AI once

Open **AI models → Add an AI**. Use what was found on this computer, choose a service and sign in or enter its key, or take **Another provider or address**. Then choose **Test it** in the **⋯** menu before adding it to an agent. The one at the top of the list answers new chats.

Saved connections can be reused across agents and conversations. Folders and favorites help organize them. **When it cannot answer** chooses another AI that takes over at a limit or an outage; **First this, then that** does the same with a longer list. Neither restarts an answer that has begun or used an app.

[Connection choices](../features/models/connecting.md) · [Model settings](../features/models/settings.md) · [Fallback policies](../features/model-fallback-policies.md)

## Add a connected tool

Open **Apps → Add an app**. Say what you need, or paste an address, a GitHub link or a command. Review where it comes from and what it asks for, then press **Try** beside one harmless tool.

Connecting a server and getting a successful tool result are separate checks. Attach the connection to your agent's AI step and review the tools it makes available. **MCP** is the connection standard that lets FLUJO and compatible AI apps use these tools.

[GitHub setup](../features/mcp/github-servers.md) · [Other connection methods](../features/mcp/overview.md) · [Interactive Apps](../features/mcp/apps.md)

## Build, talk and inspect

Open **Agents → New agent**. Describe what it should do and let an AI build it, or start with an empty agent and write its steps yourself. Choose an AI for each step and add the apps it needs. Everything saves by itself; **Try it** opens a chat beside the steps. Use **Chat** in the list of agents to talk to it later.

The **Map** shows the steps as boxes for branching, loops and handoffs, and an agent can ask another one for help. In chat, optional tool approvals and the debugger help you see what is happening. You can inspect steps and model usage, edit messages, branch conversations, and add supported file or audio inputs. Experimental Meetings bring multiple agents into a shared conversation.

[Build flows](../features/flows/README.md) · [Run and debug](../features/flows/running-flows.md)

## Schedule work after a manual run succeeds

Open **Automations** in the left column, then choose **New automation**. Say when it should start (at a set time, when files or a website change, when an app reports something or has something new, when another agent is done, or when another program asks for it), pick the agent and write the message it gets. **Run now** tries it, and **Last runs** shows how it went.

The FLUJO server must stay running. A browser tab does not have to stay open. Credentials, provider limits, failures or approval requests can still need your attention. Scheduled occurrence records help explain missed or failed runs; a schedule is not a guarantee that a task succeeded.

If **Automations** cannot refresh, it keeps showing what it last knew and says so; **Try again** reads it anew. When FLUJO does not answer **Pause all**, the page says that the automations may still be running and offers to try again. A deleted automation comes back with **Undo**, or for 30 days from **Recently deleted**.

[Scheduled occurrence accounting](../features/scheduled-occurrences.md) · [Agents with memory](../journeys/persona.md)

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

## When something goes wrong

| What you see | Try this |
| --- | --- |
| Missing model binding | Choose the AI on the agent's AI step and save |
| Login, key or quota error | Edit and test the saved model; check provider access and allowance |
| Ollama unreachable | Start Ollama where FLUJO can reach it; a container's localhost is not your host computer |
| Connected tool fails | Test it directly; inspect its runtime, command, working directory and credentials |
| Agent answers without using the tool | Check that the correct tool is attached to its AI step; ask for a result from the actual source |
| Runtime command missing | Install its prerequisite and restart after PATH changes; [proxy help](proxy.md) |
| Workspace is initializing | Let migration finish; retain data and inspect the error before attempting repair |

For support, include your install method, OS, version/revision and a redacted error in a [GitHub issue](https://github.com/mario-andreschak/FLUJO/issues) or [Discord](https://discord.gg/KPyrjTSSat). **Help → A report about this FLUJO, to send along → Create report** gathers versions, setup counts and error counts for you; it never holds names, content or keys, and FLUJO never sends it. Read it, then copy it into your message if you want.

[Start here](README.md)
