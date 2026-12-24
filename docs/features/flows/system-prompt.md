# What FLUJO tells the AI

Every AI step (Process node) sends the AI a set of instructions before the
conversation. Most of it is yours: the Start node's prompt, the model's own
prompt and the step's prompt. Between the model's prompt and the step's prompt,
FLUJO adds a short part of its own under the heading `# GENERAL INFORMATION:`.

FLUJO's part only describes what the step can really do in this run. A step
with no tools is not told about tools, a step on its own is not told it works
with other agents, and a tool is named only when the step offers it.

Your own prompts are never changed. FLUJO's part says that your instructions
take priority over it.

How much of FLUJO's part a model gets depends on its guidance level, shown as
**FLUJO guidance** in the model's settings: see
[How much guidance FLUJO gives a model](guidance-levels.md).

## The parts

| Part | Added when the step | What it tells the AI |
|---|---|---|
| Basic rules | always | Full guidance: answer the current request and stop; copy requested IDs exactly; with tools, it may make several tool calls. Light guidance: do not invent user messages, tool results or review rounds, and carry on from the latest input without repeating finished actions. |
| Workflow and hand-offs | has a hand-off (an edge to another step, Finish or a Human step) | Which hand-off tools it has. With another AI step or Subflow: it is one step of a team and should do its own part. With Finish: write the answer before handing off. |
| Other agents | can call or start a sub-agent (Subflow), message its parent or children, or was started by another agent | How to run a sub-agent and wait, start one in the background, check or stop it, list and message agents, and that its final answer goes back to the agent that started it. |
| Asking people | can ask the user a question, hands off to a Human step, or can create a ticket | When to ask the user, which hand-off waits for a person, and that a ticket does not wait. |
| FLUJO tools | has tools from the built-in `flujo` app | How to find tools it does not have, read other conversations, keep small values across runs, and run other agents. Only the tools the step really has are named. |
| Stored results | can get long tool results back as a `flujo://run/…` link | To read the full result with `read_resource` instead of running the tool again. |

A meeting participant also gets the meeting rules. They are needed for the
meeting to work, so the switches below do not remove them.

## The time each message arrived

FLUJO's part never holds the date or time: it is kept the same for the whole
chat, so the AI provider can reuse it cheaply. Instead, each new message from a
person, a schedule, a trigger, a goal round or a meeting gets one line at its
end when it arrives, for example `[FLUJO] Sent Thu 2026-12-11 14:03 (UTC-06:00)`,
in the time zone of the computer FLUJO runs on. The line is saved with the
message and sent the same way every time; tool results never get one. A step
that only sees a hand-off brief gets the line of the message that led to it.
Messages from before this change have no line. The chat shows your message
without it.

In a chat that works in a folder, a second line names it, for example
`[FLUJO] Working folder: C:/work/shop`, so a changed folder is known from the
next message on (see [Workspaces](../workspaces.md)).

When a tool call runs out of time, the AI is told that FLUJO asked the server to
stop but the tool may already have done its work, so it checks before trying
again.

## The limits that can stop it

The AI learns the real limits before they hit, so it can plan for them:

- In the last tenth of a step's tool rounds, the last tool result of each round
  ends with a line like `[FLUJO] Tool round 232 of 255, 41 min since this request.`
  Only a step or model with a round limit of its own gets it; by default there is none.
- A background job's first message says when it stops (for example after 30
  minutes), and the parent sees when each job started, how long it has run and
  when it stops.
- Persona goal rounds say `Round 4 of 10; round 2 of 6 allowed today.`, a chat
  goal says how many replies in a row may take no action before it pauses, and a
  meeting says how many discussion rounds it has.
- After a reply stopped at its output limit, the next new message says so, since
  a tool call that reply was writing never ran.

## Leave parts out

1. Open the agent in **Expert view**, select the AI step and choose **Full
   settings** in the Inspector.
2. Open the **Input / output** tab.
3. To drop FLUJO's part completely, turn on **Exclude system prompt**.
4. To drop single parts, untick them under **Parts of FLUJO’s system prompt**.
   Ticked parts are still only added when the step can use them.
5. Choose **Save changes**, then **Save** to save the agent.

The **Prompt rendering order** box shows **FLUJO system prompt** while at least
one part is left in. In the **Task** tab, the preview shows the prompt as FLUJO
would build it from the drawing. A run can add a little more, for example tools
an app lists only when it is connected, or a note that another agent started it.

Chats that already started keep the instructions they started with. A change
applies to new chats, or to every turn when the step uses **Use current
instructions each turn**.

In a FlowSpec, use `"excludeSystemPrompt": true` or, for single parts,
`"excludeSystemPromptSections": ["workflow", "people"]`. The names are `basics`,
`workflow`, `agents`, `people`, `flujoTools` and `storedResults`.

## Why it is written this way

Model makers advise short, plain system prompts that say why a rule matters,
that leave the details of each tool to the tool's own description, and that
avoid shouting words like "MUST" (see Anthropic's
[prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)
and OpenAI's [prompt guidance](https://developers.openai.com/api/docs/guides/prompt-guidance)).
FLUJO's part follows that: it only adds what no single tool description can
say, such as how the tools fit together and when to stop. Tool descriptions state
facts the same way: a hand-off to a step that has no instruction of its own says
the step sees only the brief, and a call that leaves the brief empty is answered
with an error and tried again instead of starting the step with nothing. The two basic rules
about stopping and copying IDs are kept word for word at Full guidance,
because recorded runs showed they fix real mistakes on small models (#1190,
#1191). Light guidance leaves them out for models measured without them (see
[How much guidance FLUJO gives a model](guidance-levels.md)). So far no model has met
the bar for Light, so every model gets Full
([measured so far](../../performance/harness-eval.md#measured-so-far)).

## Writing step instructions

FLUJO's part says what the step can do. Your step prompt says what it should
do. Strong models do best with a prompt that gives:

- **The goal**: what the step is for and who reads its answer.
- **The reason**: why it matters, or what goes wrong otherwise, so the model
  can handle cases you did not list.
- **When it is done**: what a finished answer looks like, for example "a
  table with one row per open ticket".

If a model works too shallowly, raise its **Effort** in the model's settings
before adding IMPORTANT or MUST to the prompt: shouted rules make newer
models overdo them, while Effort lets the model think longer.
