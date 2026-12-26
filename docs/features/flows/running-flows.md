# Run and debug an agent

An agent is a saved flow. Its page shows the steps as a **List** or as a **Map**; both change the same steps. Every step with an AI needs an existing model, and every app it uses must be connected.

1. Open **Agents**, choose the agent and then **Edit**. Choose an AI step to see its **AI model** and its **Apps**, and to change them.
2. Choose **Check it** in the menu beside **Try it**. It names what has to be fixed and what is worth a look, and leads to the step.
3. Choose **Try it**: a chat with the agent opens beside its steps. Changes are saved by themselves before it answers. To talk to it later, use **Chat** in the list of agents.
4. Send a small request and watch the answer and the work above it.

Choose **Ask first** below the message box to see every action before it runs. To go through it step by step, open **Details → Steps** and choose **Pause at my next message** under **Step by step**: a card in the chat then says what comes next, with **Next step** and **Go on**, and the details show what each AI gets and what it answered. If a run fails, inspect the reported node, input, provider error, and tool output. Fix the underlying connection or graph before retrying; repeated retries may consume provider quota or repeat external actions.

For advanced composition, review [node types](README.md), [static nodes](static-node.md), [subflow sessions](../subflow-session-scope.md), and [tool approvals](../tool-approval.md).

Schedules and triggers run while the FLUJO server is running. Start with a successful interactive run before adding unattended triggers. An agent with memory can also work on its own goals; see [Agents with memory](../../journeys/persona.md).

## When nobody watches the run

A conversation that began from a schedule, a trigger, another agent (a sub-agent), an MCP client or FLUJO itself gives its AI steps one extra tool, `report_problem`. A step uses it to say what it cannot fix by itself: missing input, a sign-in or key that fails, a tool that errors or returns nothing, a broken environment or an unclear task. The report is saved with the run, with anything that looks like a key or token hidden; a sub-agent's reports also go into the result its parent sees. The tool stays the same for the whole conversation, even when a person continues it later. Chats you start yourself, meetings and Persona steps do not get it: they have their own ways to ask you.

A step that asks a question (the `question` tool) waits for your answer, however long it takes: the run ends meanwhile, so the next start of an automation does not have to wait, and it goes on once you answered in its chat. Only a run that keeps no chat is told that nobody can answer. It goes on with its best option, and the question is kept with the run as a problem report, so you see what it wanted to know. A step that ends without handing on gets one reminder that names its hand-off tools. If it still does not hand on, the run stops there and is marked stalled, with a report saying which step stopped, instead of passing as a success.

A run also stops calmly at its limits. A step that used all its rounds, or a run that keeps passing between steps without using a tool, is asked once more, without tools, for a summary of what it did and what is left; the run then ends as "Stopped at a limit" instead of with an error.
