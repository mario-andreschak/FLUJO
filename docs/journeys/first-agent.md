# Make your first agent

You get a helper that keeps the same job for the next chat, instead of explaining it again each time.

## Before you start

Send one ordinary message first. If FLUJO asks for an AI, connect one on that page and wait for its test to pass. [First message](../getting-started/README.md).

## 1. Say what the agent should do

Open **Agents** in the column on the left and choose **New agent**.

Under **What should it do?**, write one job you understand well. For example:

```text
Turn my rough meeting notes into a short summary with decisions,
open questions, and who said they would do each next step.
Do not invent a name or decision that is not in the notes.
```

Choose the AI under **Built by**, then choose **Build it**. You can close the box while it works. When it says the agent is ready, choose **Show it**.

![The current Agents page with New agent](../../githubpages/assets/screens/agents.png)

You can also open **Other ways** to start empty, use a template, install a ready-made agent, import a file, or make **An agent with memory**.

## 2. Read what it will do

The agent page shows its job, AI, apps, abilities, memory, and steps. Read these before trying it.

- Keep the job narrow enough that you can tell whether it worked.
- If it may change files or another program, say what it may change.
- If an important choice is missing, tell it to ask instead of guessing.
- Use an AI you tested.

FLUJO saves changes on the agent page. **Versions** keeps earlier saved versions without keeping keys or passwords.

## 3. Try it with real notes

Choose **Try it**. In the chat, paste a short set of notes that contains at least one decision and one open question.

Read the answer against the notes. If it invented something, return to the agent and make the instruction more exact. If it missed something, say what every answer must contain.

The useful result is not just one good answer. It is an agent whose next answer follows the same clear rule.

## 4. Add an app only when the job needs one

An app lets the agent read or change something outside the chat. Open **Apps** in the left column and choose **Add an app**. Say what you need or paste an address, a GitHub link, or a command.

For a safe first connection, Microsoft Learn offers a public documentation app at:

```text
https://learn.microsoft.com/api/mcp
```

It needs no key. Add it, wait until it says **Works**, then open your agent and allow that app. Ask the agent a question about Microsoft documentation and check the linked source.

![The current Apps page](../../githubpages/assets/screens/apps.png)

[How the public example works](../features/mcp/launch-and-connect.md#try-a-public-app-with-no-key)

## 5. Keep the useful part

Start another chat and choose the same agent below the message box. Its job and connections stay with it; the particular notes belong in the chat.

When the manual run works, you can [start it with an automation](../start-here/using-flujo.md#schedule-work-after-a-manual-run-succeeds). If the work should keep selected facts and goals across chats, make [an agent with memory](persona.md).

[Website Builder](website-builder.md) · [Privacy and costs](../start-here/privacy.md) · [Help](../start-here/using-flujo.md)
