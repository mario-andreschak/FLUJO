# FLUJO

[![Version](https://img.shields.io/badge/version-3.52.5-green.svg)](package.json)

FLUJO gives you one place to ask an AI for work, see what it did, and come back when it needs you.

## Start with one message

1. Install FLUJO. The desktop app is the shortest way. If Node.js is already installed, run:

```sh
npx flujo-ai@latest
```

2. Open FLUJO. With the Node.js package, use [http://localhost:4200](http://localhost:4200).
3. Type what you want and send it.

If no AI is connected yet, the same page helps you sign in with ChatGPT, connect Claude or Google, enter a provider key, or use Ollama on your own computer. ChatGPT sign-in happens in the browser; it does not need a terminal command.

![A new FLUJO chat, ready for the first message](githubpages/assets/screens/chat.png)

That is enough for a first answer. Your chats stay on this computer. The AI provider and any app you use receive the parts needed to do the work.

[Installation choices](docs/start-here/install.md) · [First message](docs/getting-started/README.md) · [Privacy and costs](docs/start-here/privacy.md)

## What to do next

### Make an agent

An agent remembers how a job should be done. Open **Agents**, choose **New agent**, describe the job, and try it in a chat. The Agent Builder can start from plain words or show every step as a diagram.

![The Agents page](githubpages/assets/screens/agents.png)

[Make your first agent](docs/journeys/first-agent.md)

### Apps (MCP)

An app lets an agent work with another program. Open **Apps**, choose **Add an app**, and say what you need or paste an address, a GitHub link, or a command. FLUJO uses MCP, a shared way for AI programs to offer tools, reference material, prompts, and small views.

![The Apps page](githubpages/assets/screens/apps.png)

Some apps bring pages of their own, such as a board, a chart or a live browser. Keep them beside the chat, in a window, or on your **Dashboard**.

![A chat with the board of an app at its right side](githubpages/assets/screens/chat-view.png)

[Connect apps](docs/features/mcp/overview.md) · [Try a public app that needs no key](docs/features/mcp/launch-and-connect.md#try-a-public-app-with-no-key) · [Views of your apps](docs/features/views-of-apps.md)

### Let work start by itself

Open **Automations** after a manual run works. Choose when an agent starts: at a time, when a file or site changes, when an address is called, or when an app reports something. Every run is a chat you can inspect and answer.

![The Automations page](githubpages/assets/screens/automations.png)

[Everyday automations](docs/start-here/using-flujo.md#schedule-work-after-a-manual-run-succeeds)

### Use another computer

Open **Machines** on both computers and link them with an invitation. You can send work there, use what it has, or keep selected AI models, apps, agents without memory, and settings in step. Agents with memory are copied by hand and keep separate memories. Keys move only when you choose to copy them.

![The Machines page](githubpages/assets/screens/machines.png)

[Machines](docs/features/fleet.md)

### Come back after a few days

Questions wait under **Needs you**. Work that can safely continue goes on after a restart. Read the answer and the files or settings that changed before you use the result. **Usage** shows calls, time, tokens, and estimated provider cost when FLUJO has that information.

![The Usage page](githubpages/assets/screens/usage.png)

[What resumes](docs/architecture/goes-on-by-itself.md) · [What works today](docs/project-status.md)

## The pages in the app

| Page | What you get |
| --- | --- |
| **Chats** | Ask for work, watch it happen, answer questions, and inspect results. |
| **AI models** | Sign in, enter a key, or use an AI on your computer. Test it before relying on it. |
| **Apps** | Connect and test tools from other programs. |
| **Dashboard** | Keep the boards, charts and other views of your apps side by side. |
| **Agents** | Save a way of working, memory, apps, and an AI for reuse. One page shows all agents with memory: who needs you, who is at work, and what comes next. |
| **Automations** | Start agents later or when something happens. Runs wait when they need a person. |
| **Machines** | Link another FLUJO, send work there, and copy selected setup. |
| **Usage** | See calls, tokens, time, and estimated cost that providers report. |
| **Settings** | Choose language, storage, backup, privacy, access, updates, and limits. |
| **World** | Talk to FLUJO and open the same agents, apps, automations, and work in a spatial view (**Settings → General → Open the world**, or `/world`). |

![The AI models page](githubpages/assets/screens/ai-models.png)

World is another view of your own FLUJO. It does not publish your work or join unrelated public FLUJOs.

## What is true today

- Chats, agents, apps, automations, machines, meetings, and agents with memory are available without hidden switches.
- A chat waits when it needs your answer or approval. Its saved question comes back after a restart.
- The visual debugger can pause before each step so you can inspect what the AI gets and let it go on. A paused step is still there after a restart.
- An automation can keep running while FLUJO is running. A run that is safe to resume is recovered after a restart.
- An administrator can turn on sign-in for several people. People have private workspaces, and teams can share whole workspaces.
- Two people can edit an agent, AI model, or app. Changes to different fields are kept together; the last save wins for the same field. Earlier versions remain under **Versions** on agents and **Who changed what** on AI models and apps.
- Deleting an agent, app, or automation from its page happens at once and offers **Undo**. Programs may send a replacement plan when they need a controlled change.
- FLUJO cannot promise that an AI answer is correct or that an outside provider will be available. Check important results.

[Short project status](docs/project-status.md) · [Compare other products](docs/start-here/compare.md) · [Release notes](CHANGELOG.md)

## For people building on FLUJO

The app includes **Addresses for other programs (API)** at `/docs/api` (also linked from **Help** at `/docs`). It shows the common addresses and examples, including the OpenAI-compatible API and the MCP proxy. A page of another website is turned away until you [allow it in Settings](docs/start-here/network.md#use-flujo-from-a-web-page). The repository keeps the full developer reference:

- [Developer API reference](docs/api-reference/README.md)
- [Complete API routes](docs/api-reference/routes.md)
- [Apps and MCP](docs/features/mcp/overview.md)
- [Architecture](docs/architecture/README.md)
- [Engineering, release, and evidence documents](docs/engineering/README.md)
- [Contributing](CONTRIBUTING.md)

A source checkout uses Node.js 22 or 24 as described in [package.json](package.json):

```sh
npm ci
npm run dev
```

Useful checks include `npm test`, `npm run typecheck`, `npm run lint`, and `npm run check:docs-claims`. Read [AGENTS.md](AGENTS.md) and [the documentation rules](docs/contributing/documentation-guidelines.md) before changing the repository.

## License and help

FLUJO is MIT licensed. [Report a problem](https://github.com/mario-andreschak/FLUJO/issues) or read [Help and troubleshooting](docs/start-here/using-flujo.md).
