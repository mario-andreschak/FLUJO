<div align="center">

# FLUJO

### Build private AI agents visually. Run them your way.

**Connect your AIs and apps, build an agent, then talk to it, automate it, or call it from other software.**

**Agents as a list or a map of steps** · **MCP-native connections** · **Multi-model** · **Built-in debugger** · **Automation**

[**Install FLUJO ↓**](#-quick-install-recommended) · [**Explore features ↓**](#-key-features) · [**Watch the walkthrough →**](https://flujo.com.co/film/) · [**Website →**](https://flujo.com.co/) · [**Online demo →**](https://try.flujo.com.co/)

[![MIT License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-3.51.4-green.svg)](package.json)

</div>

FLUJO is an open-source, local-first AI workspace. Save your model and app connections once, build reusable agents as plain-language steps or visual flows, and inspect what happens when they run. Combine models, tools and other agents; branch, loop and hand off work; use the same setup in chat, background automations and external applications.

Your workspace is stored on your computer. Cloud models and connected services receive the requests you send them. [Privacy and workspace controls](#privacy-and-workspace-controls).

[![FLUJO dashboard with AI models, Apps, Agents and Talk](githubpages/film/media/walkthrough/act1-dashboard.png)](githubpages/film/media/walkthrough/act1-dashboard.png)

*Connect your AI, create an agent, then use it. Walkthrough screenshots show real FLUJO 3.46.2 screens; select an image to view it at full size.*

> FLUJO feels complicated, you're missing a feature, or you're stuck? [Join Discord](https://discord.gg/KPyrjTSSat) or [open a GitHub issue](https://github.com/mario-andreschak/FLUJO/issues). **We can only improve if we know what's wrong.**

[AI models](#ai-models) · [Apps](#apps-mcp) · [Agent Builder](#agent-builder) · [Chats](#chats) · [Automations](#automations) · [Meetings](#meetings--experimental) · [Agents with memory](#agents-with-memory) · [Integrations](#external-tool-integration) · [Project vision](#project-vision--soontm)

<a id="-quick-install-recommended"></a>

## Quick install

**Desktop app**, with its own window, desktop icon and a symbol next to the clock: [Windows](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-setup.exe) · [Mac with Apple chip](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-mac-arm64.dmg) · [Mac with Intel processor](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-mac-x64.dmg) · [Ubuntu/Debian](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-linux-amd64.deb) · [other Linux](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-linux-x86_64.AppImage). [What to expect at the first start](docs/start-here/desktop.md).

**FLUJO in your browser:** the installers below set up FLUJO and useful tool runtimes such as Git, Node.js, Python, uv and ripgrep. They download dependencies and need an internet connection. On Windows, FLUJO comes ready-made: nothing is built on your computer.

**Windows installer:** [Download the latest flujo-setup.exe](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-setup.exe).

**Windows PowerShell:**

```powershell
irm https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/install.ps1 | iex
```

**Linux / macOS:**

```bash
curl -fsSL https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/install.sh | bash
```

**Already have Node.js 22.23.4+ within 22.x, or 24.22.1+ within 24.x?** Run the published package:

```bash
npx flujo-ai@latest
```

Open [localhost:4200](http://localhost:4200) and keep the FLUJO server running. Some connected tools need additional runtimes or credentials. The Windows installers install a released version; the Linux/macOS shell installer builds the development branch by default.

[All installation choices](docs/start-here/install.md) · [Desktop app](docs/start-here/desktop.md) · [Windows](docs/start-here/windows.md) · [Linux/macOS](docs/start-here/unix.md) · [npm](docs/start-here/npm.md) · [Docker](docs/start-here/docker.md) · [Build from source](docs/start-here/source.md)

<a id="-key-features"></a>

## Key features

### AI models

- **Choose your provider:** OpenAI, Azure OpenAI, Anthropic, Google Gemini, X.ai, OpenRouter, supported subscription connections, or local models through Ollama.
- **Found first:** plans you are already signed in to on this computer are one click away; any other service takes an address and a key. Test an AI before using it.
- **Subscription and CLI options:** Claude Subscription uses the Claude Agent SDK; Codex and Google's official Antigravity CLI have their own login and host requirements. Provider access and allowance still apply. An Antigravity Google sign-in serves only your own flows and chats, as [Google's terms](docs/features/models/antigravity-runtime.md#staying-within-googles-terms) require; other apps and other people need a Gemini API key.
- **Reuse and organize:** keep connections in folders, mark favorites and select different models for different AI steps.
- **Stand-ins:** choose which other AI answers when one is used up or down, before output or tool activity begins.

[![A saved AI connection passes the provider and FLUJO tool-round-trip checks](githubpages/film/media/walkthrough/act1-model-test-success.png)](githubpages/film/media/walkthrough/act1-model-test-success.png)

[Model connections and supported logins](docs/features/models/connecting.md) · [Model settings](docs/features/models/settings.md) · [Fallback behavior](docs/features/model-fallback-policies.md)

<a id="connected-apps-mcp"></a>

### Apps (MCP)

Give agents access to files, browsers, APIs and other services through the **Model Context Protocol**.

- **One field for every way:** say what you need, or paste an address, a GitHub link, a command or a config. FLUJO sees what it is, offers ready-made apps and searches the open [MCP Registry](https://registry.modelcontextprotocol.io) while you type. An AI can also find an app and set it up.
- **More than tools:** browse tools, resources and reusable prompts; configure roots and opt-in model sampling where supported.
- **Inspect before attaching:** open an app, press **Try** beside a tool, look at its files and views. A saved connection and a successful operation are separate checks.
- **Interactive MCP Apps:** compatible tools can return an interface inside chat. Support depends on the server's declared capabilities.
- **Reuse outside FLUJO:** explicitly expose a configured server through FLUJO's local MCP proxy for another compatible client.

[![The app list with six configured MCP servers (FLUJO 3.46.2), including the newly connected Desktop Commander](githubpages/film/media/walkthrough/act2-desktop-commander-connected.png)](githubpages/film/media/walkthrough/act2-desktop-commander-connected.png)

<details>
<summary>GitHub setup and the tool inspector</summary>

Paste the address of a repository. FLUJO downloads it, finds out how it starts, installs and builds it, and adds the app. What it cannot find out, you enter yourself. The two pictures show FLUJO 3.46.2.

[![The GitHub connection form recognizes DesktopCommanderMCP and shows its clone destination](githubpages/film/media/walkthrough/act2-github-parsed.png)](githubpages/film/media/walkthrough/act2-github-parsed.png)

In the details of an app you browse and call its tools directly:

![MCP tool inspector with a server's available tools and inputs](githubpages/img/mcp-tool-tester.png)

</details>

[Guide to apps](docs/features/mcp/overview.md) · [GitHub setup](docs/features/mcp/github-servers.md) · [Interactive Apps and limits](docs/features/mcp/apps.md)

### Agent Builder

Start simple, then add the structure your task needs.

- **Describe it:** say what the agent should do, and an AI builds it for you.
- **List:** write and order the steps yourself, in plain language.
- **Map:** see the same steps as boxes, move them and connect them.
- **Templates and ready-made agents:** start from what others have written.
- **Branching and handoff:** let a model choose the next specialist or path based on the conversation.
- **Loops:** return to an earlier step for another pass.
- **Subflows:** reuse another flow as a step, with configurable input context and output handling.
- **Per-step scope:** choose each AI step's model, instructions, tools and resources. Review AI-generated flows before running them.

[![A saved agent with its AI task and connected app](githubpages/film/media/walkthrough/act3-agent-saved.png)](githubpages/film/media/walkthrough/act3-agent-saved.png)

*List and map are views of the same agent. This recording uses a Website Builder as one example.*

[![The same saved agent as a map, with Start, AI task, connected app and Finish nodes](githubpages/film/media/walkthrough/act3-expert-graph.png)](githubpages/film/media/walkthrough/act3-expert-graph.png)

#### Branching, loops and orchestration

Connect one node to several successors, then describe when its handoff tools should choose each path. Connect a node back to an earlier step to create a loop. Combine these patterns to coordinate several specialists.

![Branching between agent steps](https://github.com/user-attachments/assets/73be3153-5dea-4729-bf10-40657b2a12c4)

<details>
<summary>Handoff tools, loops and orchestration examples</summary>

![Branching handoff tools](https://github.com/user-attachments/assets/d3bc188f-8a7a-4fb0-830c-e4d85a9a37bf)

![Looping back to an earlier step](https://github.com/user-attachments/assets/3c026812-a895-4c3a-a37d-fe51550b273b)

![An orchestration graph combining multiple handoffs](https://github.com/user-attachments/assets/0a3abfe9-8e83-49ea-a8da-bede3bed31e3)

</details>

<a id="orchestration--subflows"></a>

#### Reusable subflows

Drop in a **Subflow** node to call another flow. Choose what context it receives and how its output appears in the parent run.

![Subflow configuration](githubpages/img/flow-subflow-config.png)

[Node reference](docs/features/flows/README.md) · [Context and output modes](docs/features/README.md#process-node-vs-subflow-node-inputoutput-modes)

### Chats

- **One place for every AI and agent:** write a message, choose who answers, and change it in the middle of a chat. All chats stand in the left column of every page, those that need you first.
- **See the work:** a chat shows what it did in one line, and every step and tool result when you open it. **Details** has its goal, helpers, changed files, apps, steps and requests to the AI.
- **You decide how much it may do on its own:** ask first, or don't ask. Questions stand in the chat and on Start and wait as long as you need. This controls actions; it does not sandbox local programs.
- **Step by step:** hold the work before each step, look at everything, and let it go on one step at a time.
- **Files, pictures, speech and second thoughts:** add files or speak, edit a message, go back with Undo, branch the chat to try a different direction, or ask another AI about an answer.

![A chat with the work it did, its answer and the details beside it](docs/images/readme/chat-handoff.png)

![A chat whose work is held before each step](githubpages/img/chat-debugger.png)

[Run and debug agents](docs/features/flows/running-flows.md) · [Chat commands and dynamic references](docs/features/dynamic-references.md)

### Automations

Run a saved agent on a schedule or when something happens. **The FLUJO server must stay running; the browser tab can be closed.**

| What starts it | Example |
| --- | --- |
| At a set time | Prepare a daily report or run on a cron pattern of your own |
| Another program asks for it | Start work from an authenticated call by another service |
| Files change | Process a file when it appears or changes in a watched folder |
| An app reports something | React to an event an MCP app sends |
| Something is new in an app | Ask an MCP tool again and again and react to changed results or new items |
| A website changes | React when fetched page content changes |
| Another agent is done | Chain work after an agent completes or fails |

The page shows automations as a list with their last runs, over a day, and on a map of what starts what. The day and the map show the plan; the last runs show what really ran.

<details>
<summary>The WhatsApp example</summary>

Combine **When something is new in an app** with a WhatsApp MCP server to build an auto-responder. Its operation depends on the connected server, account access and agent configuration.

![WhatsApp auto-reply example](githubpages/img/whatsapp-demo.png)

</details>

Failed tools, provider limits and approvals can need attention. Schedule catch-up can admit one missed occurrence; it does not replay every missed run. The page keeps what it last knew when FLUJO does not answer, and offers **Try again**.

[Automation setup and recovery](docs/start-here/using-flujo.md#schedule-work-after-a-manual-run-succeeds) · [Scheduled occurrence accounting](docs/features/scheduled-occurrences.md)

### Meetings — experimental

Bring multiple agents into a shared conversation around a topic. Open **All meetings** in the **…** menu at the top of the left column, then choose participants and facilitation.

[![The meeting wizard shows Topic, Participants, Facilitation and Review](githubpages/film/media/walkthrough/act5-meeting-setup.png)](githubpages/film/media/walkthrough/act5-meeting-setup.png)

*The walkthrough previews this setup without creating or running a meeting.*

<details>
<summary>Earlier multi-agent meeting example</summary>

![Agents participating in a shared meeting](https://github.com/user-attachments/assets/b70cf527-743e-4a71-a9a1-8ba9c36a2bf0)

</details>

### Agents with memory

An agent with memory stays: it has a name, remembers what matters, keeps its own tasks and works on goals. Review its work and memories, adjust its setup, and pause or stop ongoing goals. You find it under **Agents**, and make one with **New agent → An agent with memory**.

[![Maya's Persona desk shows memory, conversations, tasks, activity history and recently finished work](githubpages/film/media/walkthrough/act5-maya-desk.png)](githubpages/film/media/walkthrough/act5-maya-desk.png)

[Follow Maya's workshop example](docs/journeys/persona.md). Its three “days” are compressed demonstration sessions, with operator review and corrections; they do not establish unattended reliability over elapsed days.

### External tool integration

Reuse FLUJO from Cline, Roo Code, Cursor, an OpenAI SDK client or another compatible MCP client.

| Surface | Use |
| --- | --- |
| `http://localhost:4200/v1` | Select a `flow-<your-flow-name>` model to run an agent through the OpenAI-compatible API |
| `http://localhost:4200/mcp-flows` | Access flows through FLUJO's MCP transport |
| `http://localhost:4200/mcp-proxy/<server-name>` | Reuse an explicitly exposed MCP server's tools and resources; the proxy is currently localhost-only |

A flow that uses an Antigravity model without an API key does not answer other apps through `/v1`: Google's terms do not allow its sign-in as the model of another app's agent. Give that model a Gemini API key, or call the flow as a tool through `/mcp-flows`. See [Staying within Google's terms](docs/features/models/antigravity-runtime.md#staying-within-googles-terms).

The default local profile accepts a compatibility API-key value; that value is not authentication. An explicitly enabled owner policy requires an issued, scoped bearer. These interfaces have exposure and workspace-access rules; see the [API reference](docs/api-reference/README.md).

FLUJO connects **to Ollama** as a model provider. It does not expose an Ollama-compatible server endpoint.

#### Built-in API documentation

Open **/docs** in the running app for searchable HTTP documentation with examples for chat, conversations, models, flows, MCP, automations and administration. The reference is curated; the [route inventory](docs/api-reference/routes.md) covers the source handlers.

![Built-in API documentation](docs/images/readme/docs.png)

[Developer and integration guide](docs/start-here/developers.md)

<a id="-getting-started"></a>

## Getting started and examples

1. Install FLUJO and open **AI models → Add an AI**. Connect one and test it.
2. Add any tools your task needs under **Apps**; try an operation before attaching them.
3. Open **Agents → New agent**. Describe what it should do, or start with an empty one and give its steps an AI and apps.
4. Choose **Try it** to talk to the agent beside its steps.
5. After a manual run succeeds, add an automation or connect an external client if your task needs it.

Choose an example:

| Guide | What it demonstrates |
| --- | --- |
| [First AI-only conversation](docs/getting-started/README.md) | The shortest path from a model connection to a reply |
| [Coffee-reading helper](docs/journeys/first-agent.md) | Install a web-reading tool from GitHub, use it in chat and check the answer against its source |
| [Website Builder](docs/journeys/website-builder.md) | Reuse a general agent for a site brief, then review and revise its local output |
| [Plan with Maya](docs/journeys/persona.md) | Continuing context, memory and goals across resumed demonstration sessions |

[Everyday use and recovery](docs/start-here/using-flujo.md) · [Compare working styles with Claude, Goose, Dify, n8n, OpenClaw and Hermes](docs/start-here/compare.md) · [Full documentation](docs/README.md)

<details>
<summary>Installation, updates and maintenance</summary>

The detailed instructions remain available for each setup:

- [Newer versions: how FLUJO renews itself, and the way back](docs/start-here/new-versions.md)
- [Windows installer, PowerShell options and updates](docs/start-here/windows.md)
- [Linux/macOS installation and updates](docs/start-here/unix.md)
- [Run the published npm package](docs/start-here/npm.md), including data paths and embedded launcher settings
- [Build from source](docs/start-here/source.md), with supported Node versions and manual setup
- [Docker](docs/start-here/docker.md), including persistent volumes, rebuilds, tool runtimes and Apps ports
- [Corporate proxies, custom certificates and browser-download recovery](docs/start-here/proxy.md)
- [Windows uninstall and backup guidance](docs/start-here/uninstall.md)

</details>

## Privacy and workspace controls

- **Local workspace storage:** models, agents, chats and settings live on your computer. Cloud providers and remote tools receive the data required for their requests and may charge separately.
- **Credential protection:** set your own encryption password. The public default is obfuscation, not a private vault; historical plaintext records need explicit repair. [Encryption and migration](src/utils/encryption/README.md).
- **Shared values:** store a credential or value once in **Settings → Running and limits → Values apps share**, then bind it into model and app configurations.
- **Workspaces and backups:** organize projects separately, back up and restore them. Backups and portable-worker snapshots can contain credentials. [Workspaces](docs/features/workspaces.md) · [Transfer rules](docs/features/hot-clone-workspace.md).
- **Usage sharing:** an anonymous daily-active pulse is on by default. It contains version/platform/install metadata and a daily-changing identifier, not prompts, keys or conversation content. The start page says so once before the first one is sent; the switch is in **Settings → Privacy and access**.

<a id="network-exposure"></a>

### Network exposure

The default installation is for one trusted operator on localhost, without a sign-in screen. To require a password, also for a FLUJO only you use, turn on sign-in in **Settings → People**; no environment variables are needed. Saved keys (API keys, tokens) are protected by the computer's own key store (Windows data protection, the macOS Keychain or the Linux keyring) where one is available; **Settings → Privacy and access** shows the protection and the recovery key. **Who can open FLUJO** there controls exposure, not authentication. Deliberate LAN or public exposure needs appropriate authenticating controls; public/shared hosting acceptance remains open. Workspace selection does not provide user isolation.

![Network access settings](docs/images/readme/settings.png)

[Network deployment guide](docs/start-here/network.md) · [Privacy and costs](docs/start-here/privacy.md) · [Security policy](SECURITY.md)

## Roadmap and maturity

| Capability | Current scope |
| --- | --- |
| Model connections, chat and visual agents | Available, including branching, loops, subflows, debugging and tool approvals |
| AI-assisted flow generation | Available; review the generated steps and tool access |
| MCP connections and interactive Apps | Available within the server's capabilities and documented protocol limits |
| Automations, as a list, over a day and as a map | Available while the server runs; inspect results and recover failures |
| Workspaces and portable workers | Available within their data, authentication and credential-transfer boundaries |
| Meetings, agents with memory and their own goals | Experimental; supervision and recovery can be needed |
| MCP Skills, resumable subflow sessions and selected generators | Opt-in experiments; see their feature flags and guides |
| Shared or team use (several users on one FLUJO) | Not supported yet: one owner per installation ([#212](https://github.com/mario-andreschak/FLUJO/issues/212)) |

[Project status](docs/project-status.md) · [Release history](CHANGELOG.md) · [Persona acceptance criteria](docs/performance/persona-goal-endurance-acceptance.md)

### Project vision — Soon(tm)

**World: one avatar, one voice, and work that happens in the background.** One virtual home to bring everything into one place.

![Project vision for an avatar and a shared virtual home](https://github.com/user-attachments/assets/87532478-460c-4439-b635-f7b9020e181a)

**Swarms: bring FLUJO into the cloud.** One machine, ten machines, a hundred machines — with a long-term ambition of thousands of agents working together, using supported Claude/Codex subscription access and a copy of your local MCP configuration.

![Project vision for agent swarms across machines](https://github.com/user-attachments/assets/bee2aa60-ab8f-46b8-9e57-225529bda2fe)

These are longer-term ambitions. Related directions include real-time voice, deeper roots/checkpoint support and builds suited to smaller devices. See the [current project status](docs/project-status.md) or [share a feature request](https://github.com/mario-andreschak/FLUJO/issues).

## Contributing and community

Contributions, bug reports and ideas are welcome. [Read the contributor guide](docs/contributing/README.md), pick a [starter task](docs/contributing/starter-backlog.md), or open a pull request. Maintainers have a separate [release procedure](docs/npm-release.md).

- [GitHub issues](https://github.com/mario-andreschak/FLUJO/issues) · [Discord](https://discord.gg/KPyrjTSSat)
- Project author: [mario-andreschak](https://github.com/mario-andreschak) · [LinkedIn](https://www.linkedin.com/in/mario-andreschak-674033299/)
- [Original product film and studio](https://flujo.com.co/short/) · [Guided walkthrough](https://flujo.com.co/film/)
- [Developer notes, response formatting and debugging options](docs/start-here/developers.md#response-and-debugging-options)

FLUJO is [MIT licensed](LICENSE), powered by [PocketFlow](https://the-pocket.github.io/PocketFlow/), and built with Cline, Claude Code and a lot of love.

### Bonus: “A sad song about MCP”

[![FLUJO animated short: A sad song about MCP](https://github.com/user-attachments/assets/e83cf81d-e5db-451c-9599-77dcdbe4ba2c)](https://www.youtube.com/watch?v=boOS9XHQdZc)

## Star History

<a href="https://www.star-history.com/?repos=mario-andreschak%2Fflujo&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=mario-andreschak/flujo&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=mario-andreschak/flujo&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=mario-andreschak/flujo&type=date&legend=top-left" />
 </picture>
</a>

## Ecosystem

[![MseeP.ai listing](https://mseep.net/pr/mario-andreschak-flujo-badge.png)](https://mseep.ai/app/mario-andreschak-flujo)
[![FLUJO on MseeP](https://mseep.ai/badge.svg)](https://mseep.ai/app/3f62578d-605f-474c-9472-c5e40df60ee0)
