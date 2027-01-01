# What FLUJO can do today

FLUJO turns one request into a chat you can watch, then lets you save the useful way of working as an agent.

## Ask for work

Write what you want as you would to a person. Give the chat a folder when the work is about files. Choose when the agent asks before it uses tools. A new person's first chat starts with **Ask when it matters**; later new chats use that person's last choice.

A question or approval waits under **Needs you**. Saved work that is safe to continue comes back after FLUJO starts again. A result still needs your judgment.

[Send the first message](../getting-started/README.md) · [When the agent asks](../features/tool-approval.md)

## Choose the AI

On **AI models**, you can:

- sign in with ChatGPT in the browser;
- connect Claude or Google using the steps on the page;
- enter a provider key;
- use a model in Ollama on this computer or another one;
- add fallbacks that try another model before output or tool work begins.

The provider decides which models, inputs, allowance, and prices are available. **Test it** checks the saved connection and a small tool round trip.

[AI model choices](../features/models/connecting.md) · [Fallbacks](../features/model-fallback-policies.md)

## Give it apps

On **Apps**, say what you need or paste an address, a GitHub link, or a command. Test an app before giving it to an agent. Apps can offer tools, reference material, reusable prompts, and small views inside a chat.

An app may run on this computer or answer at an address. Some ask you to sign in or enter a key; public apps may need neither.

[Apps](../features/mcp/overview.md) · [Public Microsoft Learn example](../features/mcp/launch-and-connect.md#try-a-public-app-with-no-key)

## Save an agent

An agent keeps its job, AI, apps, abilities, and memory together. Start from plain words or build its steps. Branches, loops, meetings, other agents, and human questions can all be steps. The diagram and the run show what happened.

An agent with memory keeps chosen facts and goals across chats. You can read and change its memory, pause its work, and decide what it may do alone. It may still wait for you, a provider, an app, or a machine.

[Build an agent](../features/flows/README.md) · [First agent](../journeys/first-agent.md)

## Start it later

An automation starts an agent at a time you choose or when something happens. It can watch a file or website, accept a call at an address, poll an app, or react to an event. Every run is a chat with a history.

Automatic work needs FLUJO to be running. When a run needs an answer, it waits. Work that has a safe saved continuation resumes after a restart; an uncertain outside action asks what happened before it runs again.

[Automations](using-flujo.md#schedule-work-after-a-manual-run-succeeds) · [Restart recovery](../architecture/goes-on-by-itself.md)

## Use more than one computer

**Machines** links another FLUJO. You can send work there, use its AI models, agents, and apps when allowed, and copy selected setup. **Keep up to date there** sends later changes for the selected AI models, apps, agents without memory, and settings. Agents with memory are copied by hand, and each copy keeps its own memory. Keys and logins move only when you choose that.

[Machines](../features/fleet.md)

## Work with several people

An administrator can turn on sign-in under **Settings → People**. Each person has private workspaces. A team shares whole workspaces with owners, members, or people who may only look.

When two people change different fields of an agent, AI model, or app, both changes stay. For the same field, the last change counts. Earlier text and settings remain under **Versions** on agents and **Who changed what** on AI models and apps.

[Several people](../guides/multi-user.md)

## Use another view or another program

**World** (**Settings → General → Open the world**, or `/world`) is a spatial view of the same work in your FLUJO. You can talk, open agents, see places for apps and automations, and return to the regular pages. It does not connect unrelated public installations.

Other programs can call agents through the OpenAI-compatible API or use configured apps through the MCP proxy. The in-app **Addresses for other programs (API)** page shows common examples; the repository has the complete reference.

[For developers](developers.md) · [Complete routes](../api-reference/routes.md)

## Know the boundary

| Part | What happens today |
| --- | --- |
| Chats and agents | Work runs, shows its steps, and waits when it needs you. |
| Apps and AI models | Tests check a real connection, but outside services can still fail later. |
| Automations | Start while FLUJO runs; saved safe work can recover after a restart. |
| Agents with memory | Keep selected memory and goals; they still need review and can wait. |
| Meetings | Keep the discussion and its result; a discussion is not proof the job is correct. |
| Machines | Copy or keep selected setup in step; outside files and unselected items stay where they are. |
| Several people | Sign-in separates private workspaces; team roles control a whole shared workspace. |
| World | Shows the same FLUJO in another form; it is not a public shared world. |

[What works today](../project-status.md) · [Privacy and costs](privacy.md) · [Compare alternatives](compare.md)
