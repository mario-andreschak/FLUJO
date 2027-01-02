# Keep a project moving with an agent that remembers

You get one agent for work that lasts across several chats. It keeps selected memories, a goal, and its own task list, while you can pause it and review what changed.

## Make the agent

Open **Agents** in the left column and choose **New agent**. Under **Other ways**, choose **An agent with memory**.

Give it:

- a name;
- **What is it there for?**;
- the template it **Starts from**;
- an AI that has passed its test.

Choose **Create**. Its page is where you set its apps, abilities, memory, and what it may do on its own.

![The current Agents page](../../githubpages/assets/screens/agents.png)

## Give it one clear goal

On the agent's page, add a goal with a result you can inspect. For a workshop planner, that might be:

```text
Prepare a 90-minute beginner coffee workshop pack.
It is finished when there is a plan, an invitation marked DRAFT,
a shopping list with quantities, and a run sheet that matches the
latest date, place, and number of people.
Ask before sending anything or buying anything.
```

Say what must be true before the goal is complete. If success is left vague, the agent may keep working or stop at a result you did not mean.

## Review what it remembers

The agent can suggest memories. Read each suggestion before accepting it. Use **Correct** when the fact is close but wrong, and **Forget** when it should not guide later work.

An old memory may remain even after a newer chat changes the plan. Mark the current important facts clearly and check them before a final run.

## Return after a few days

Questions wait under **Needs you**. Work with a safe saved continuation can go on after FLUJO starts again. A provider limit, broken app, missing approval, or unclear outside action may still pause it.

When you return:

1. Open **Needs you** and answer waiting questions. With several agents, **Agents → All agents with memory** [shows all of them at once](../features/agents-with-memory.md).
2. Read the latest chat and the agent's activity.
3. Check its memories and open tasks against the latest decisions.
4. Read the actual files or drafts, not only the completed label.
5. Pause the goal before making a large change to its instructions.

![All agents with memory on one page, the one that asks something first](../../githubpages/assets/screens/agents-with-memory.png)

A completed goal means the saved success check passed. It does not prove that every fact, quantity, or outside result is correct.

## Start it at a time

An automation can start this agent at a time you choose or when something happens. Set up the automation only after a manual run works. Under **When it asks you**, choose what happens when a tool needs approval. A waiting question becomes a chat under **Needs you**.

[Automations](../start-here/using-flujo.md#schedule-work-after-a-manual-run-succeeds) · [When the agent asks](../features/tool-approval.md) · [What comes back after a restart](../architecture/goes-on-by-itself.md)
