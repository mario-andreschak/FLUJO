# When the agent asks you

An agent works with tools: it runs commands, changes files, uses your apps. Each
chat has one choice for when it asks you first. It is called "When it asks you"
(below the text of the message box) and counts for every AI, helper, AI team and
automation that works for this chat.

| Choice | What happens |
|---|---|
| **Ask first** | Asks before every use of a tool. |
| **Ask when it matters** | Reads and works by itself in the folder of the chat. Asks before it deletes something FLUJO cannot bring back, deletes or changes something elsewhere, publishes, sends, signs in, pays, shows passwords to the AI, or does something FLUJO cannot judge. |
| **Don’t ask** | Does everything by itself, also what cannot be undone. |

The starting choice depends on where the work begins:

- **On the chat page:** the first chat of a person starts with **Ask when it
  matters**. Later new chats start with what that person chose in their last own
  chat. Another person's choice does not change it. A person who used FLUJO
  before this choice existed keeps **Don’t ask** until they choose something else.
- **From another program:** a new chat created by a program starts with **Don’t
  ask** unless the program sets an approval policy. An existing chat keeps its saved
  choice. If the program asks FLUJO to fail instead of waiting, a tool that needs
  approval returns `approval_required` and does not run.
- **From an automation:** the automation saves its own choice, under **When it asks
  you**. One made on the Automations page starts with the same choice as a new chat.
  One made from a chat takes over the choice of that chat. One made by a program that
  sets no choice, or saved before the choice existed, does its work without asking
  (**Don’t ask**).

Files an agent changes, overwrites, moves or deletes come back with one click, at every
choice: FLUJO keeps how they were ([files can always come back](../architecture/earlier-files.md)).

What exactly matters stands in Settings → Privacy and access → "When agents ask
you". The same place says how often this computer asks at least, whatever a chat
says; only an admin of the computer can change that. The button below the message box
always shows what counts, and its menu says when that is the rule of the computer.

It is a question, not a lock: a script that lies in the folder of the chat may run
without a question, and it can do whatever you can do.

Three things never ask: asking you something, reading what FLUJO itself keeps of
this chat, and waiting for a tool that still works.

## The card

- It names the tool or shows the whole command, and says in a sentence what
  happens and what can go wrong.
- **Allow** runs it. **Don’t allow** does not, and you can tell the AI what to do
  instead.
- **Always allow here** also allows every later action of this kind: for a command
  the program with its subcommand ("git push"), for deleting the one file or
  folder with everything in it, for changing the folder the file lies in, for an
  app that tool. "Here" is the folder of the chat, or this chat when it has none.
  The card says which. It is not offered for passwords, signing in, paying, a push
  that overwrites or deletes, a command whose options say where it acts
  (`fly deploy --app other`) or that runs another one (`docker run`), and where
  this computer asks in every chat.
- What you allowed for good stands in the settings and in the details of the chat,
  each with **Take back**. If the app changes the tool later, FLUJO asks again.
- **Several calls at once:** each call is decided on its own. The AI continues
  only after every call of that batch has an answer.
- **A freer choice while cards are open** does not run them. They still need a
  click, or the run can be stopped.
- **A change while the agent works** is saved at once and applies from the
  agent's next tool call.
- **Reloading the page or restarting FLUJO** brings the card back, also while an
  agent that runs its own tools (Claude, Codex, Antigravity, a sub-flow) waits.
- **Saving the choice failed:** the box shows the saved choice again and the chat
  says "The new settings of this chat were not saved. The old ones are back."
  Nothing else appears on success.
- **Everywhere:** the chat stands under "Needs you" in the list, before the chats
  that could not finish and with the newest question first. The question shows on
  Start and can be answered there, and the title of the browser tab counts it.
- **Keyboard and screen readers:** the question is read out when it appears, and
  every button works with Tab and Enter.

## Where the choice comes from

The saved choice of the conversation is the only source:

- The chat saves it when it changes, and sends it with a message.
- `/v1/chat/completions` takes `metadata.requireApproval` as `"true"` ("Ask
  first") or `"false"` ("Don’t ask"; the JSON booleans work too). `"true"`
  together with `metadata.approvalLevel: "matters"` means "Ask when it matters".
  A value saves that choice for this run and the ones after it. **Left out, the
  saved one applies.** Any other value is refused with
  `400 invalid_require_approval`.
- **With a message, a program from outside can make a chat ask more, never less.**
- `PATCH /v1/chat/conversations/{id}` takes `requireApproval` as `true`, `false`,
  `"ask"`, `"matters"` or `"never"`. This and `PATCH /v1/chat/conversations/{id}/setup`
  are how the page saves your click, and FLUJO takes them from every caller it lets
  change chats. So a program you gave that right can also choose less. How often
  this computer asks at least still counts then.
- A run reads the choice each time it accepts a batch of tool calls, and an agent
  that runs its own tools reads it before each call, so a change saved mid-run
  applies from the next batch. While such a save is still being written, the next
  batch asks.

`GET /api/permissions` lists what you allowed for good (`?chat=` only what counts
in one chat), `DELETE /api/permissions?id=` takes one back, and
`PUT /api/permissions` with `{"atLeast": "matters"}` sets how often this computer
asks at least.

## One gate for every path (#1284)

Every tool call FLUJO runs for an AI goes through the same gate, whichever way
the call comes in:

| Where the call comes from | How it waits | Where the person answers |
|---|---|---|
| Ordinary AI step (OpenAI, Anthropic, Gemini, Ollama and similar) | The run pauses and is saved | The chat card, `POST /v1/chat/conversations/{id}/respond`, or the approval inbox for automations |
| AI that runs its own tool loop (Claude subscription, Codex, Antigravity) | The run waits live and is saved | The same chat card and `/respond` route |
| Sub-flow | The child run waits live and is saved, in the conversation the person is viewing | The same chat card |
| A tool called from a code-mode program (`run_tool_script`) or through `call_tool` (#1448) | The program waits live and is saved; the card shows the real tool and its arguments | The same chat card and `/respond` route |
| Static node with "wait for a person", Human step | The run pauses and is saved | The chat card, the approval inbox, or `/api/human-tasks`; a Human step also through an MCP task's input form |

Whether a call asks is one decision for all of them:
[approval levels](../architecture/approval-levels.md). The gate code is
`src/backend/execution/flow/toolApprovalGate.ts` and runFlow's pause. The lint rule
`flujo/single-tool-approval-gate` fails when other code reads the choice itself, adds a new place that answers
approvals, or pauses a run for approval itself.

### When nobody answers

- **Every approval waits until someone answers**, stops or deletes the chat, or
  writes a new message. It survives a restart and shows as "Waiting for you".
- An ordinary AI step holds no model process meanwhile. An AI with its own tool
  loop, or a sub-flow, keeps its process while FLUJO has room. When FLUJO needs
  the memory, or restarts, that process ends and the approval stays: after a yes
  FLUJO runs the call once and the AI goes on with its result. How each kind of AI
  waits: [Waiting for a person](../architecture/human-input-waiting.md).
- **A run that has no conversation to ask in** never runs the tool on its own.
  It ends with an `approval_required` error.

The gate never says yes on its own.

### A restart in the middle

- Calls that wait in a saved pause are still waiting after a restart.
- FLUJO saves an approval before the tool starts: the call leaves the card and
  the saved batch. If FLUJO stopped while an approved tool was running, the approval
  is used up and the chat asks whether the call happened: "It happened, go on",
  "Do it again" or "Stop" ([Work goes on by itself](../architecture/goes-on-by-itself.md)).
  An attempt that failed half way is settled at once, with the result "This approved tool
  call was interrupted … so FLUJO did not run it again".
- This is stored in the shape every FLUJO version reads (the call is no longer
  in the waiting batch), so going back to an older version cannot run such a
  call a second time either. A conversation saved by an older version, where an
  interrupted call still waits, is settled as interrupted on the next Approve.

## Automations and the approval inbox

The form of an automation offers the same three choices as a chat, under **When it
asks you**. A new automation starts with the choice of a new chat, or of the chat it
is made from; an existing automation keeps what it has. The choice counts for an agent with memory too. The automation
sets the gate when it creates its conversation; after that the conversation's
saved choice decides.

| Choice | `approvalPolicy` | A call that needs approval |
|---|---|---|
| **Don’t ask** | `auto` (also when left out) | Runs, except where a step of the agent asks for approval itself: that waits |
| **Ask when it matters** | `matters` | A call that matters waits under "Needs you" and in the approval inbox (`GET /api/approvals`). Everything else runs. |
| **Ask first** | `pause` | Every call waits there |

| Any other run | A call that needs approval |
|---|---|
| `approvalPolicy: fail`, which only programs set | The run fails with `approval_required`. The tool does not run. |
| Any other run that is not saved, such as the agent that checks a trigger | The run fails with `approval_required`. The tool does not run. |

Where this computer asks in every chat, an agent another program starts as a tool
is saved first, so its question waits in its chat.

`GET /api/approvals` lists each waiting batch with an `approvalId`. Send the
decision to `POST /api/approvals/{approvalId}` with
`{ "action": "approve" | "deny", "toolCallId"?: "<id>" }`. Without `toolCallId`
every call of that batch that still waits gets the same answer; calls the run
makes after it continues are never included. An `approvalId` belongs to one
batch: once that batch is decided it stops working (`404`), and the next batch
gets a new one. Entries saved before this change keep the conversation id as
their `approvalId` until their batch is decided.

Calls a running agent or sub-flow waits on live are listed as well, one entry
per call with `"live": true`, the conversation and the tool name (never the
arguments). `POST` its `approvalId` the
same way: the run goes on at once and the answer is
`{ "status": "running", "live": true }`. The id names that one call and stops
working once the call is answered.

`GET /api/needs-you` lists approvals together with every open question, form and
Human step, also those of your other machines, and `POST /api/needs-you/{id}`
answers any of them.

## Approval required by a flow step

The choice counts for one conversation. A flow author can also state
what must never run unasked, in the Process step:

- `requireApprovalFor`: a list of MCP tool names. Calls to them in this step
  always wait for a person.
- `requireApprovalForWrites`: `true` makes every MCP tool in this step wait
  unless its server marks it read-only (`readOnlyHint: true`). A tool with no
  hint counts as one that can change data. In the step editor (under **More options for this step → How it uses tools**) this is the
  switch **Ask me before it changes something**.

A step rule can only add to the choice of the chat, and no "Always allow here"
takes it away. With "Ask first" every call still asks. When only some calls of a batch need approval, the others run
first and the run then waits for the rest. The rule uses the same gate, so it also asks live inside a sub-flow. A tool a server wrongly marks
read-only does not wait, because the hint comes from the server.

## Not part of the approval decision

- Rules for an agent with memory (`behaviorRules`): they decide which abilities the
  agent has, never whether a call may run.
- Per-tool `autoApprove`, "always deny" decisions and default policies by the name of
  a tool, server or path. They were removed in commit `9c99e755` (#438) and must not
  come back: they lived beside the gate, went by names, and nobody could see them.
  "Always allow here" is part of the one decision, goes by ids, and stands in a list.

## Design and tests

- Design: [approval levels](../architecture/approval-levels.md),
  [single-gate proposal](../architecture/tool-approval-single-gate-proposal.md)
- `__tests__/approvals`: what asks at which level, hostile commands and paths,
  "Always allow here", what this computer demands.
- `__tests__/flow/toolApprovalGate.test.ts`: live waits without an end, no
  approver means no run.
- `__tests__/chat/respondApprovalGate.test.ts`: missing setting means off on
  resume, restart during a wait, no second run after a crash.
- `__tests__/scheduler/approvalsRoute.test.ts`,
  `__tests__/scheduler/pendingApprovalsStore.test.ts`: batch receipts, old
  receipts after a later batch, an inbox that cannot be read is never emptied.
- `__tests__/flow/stepToolApproval.test.ts`, `__tests__/flow/subflow.test.ts`:
  step rules and sub-flows.
- `__tests__/chat/applyApprovalDecision.test.ts`: the decision is saved before
  the tool starts, in a form a rolled-back version also honours.
- `__tests__/flow/toolApprovalDuringRun.test.ts`: real runs; the saved setting
  when a request says nothing, another choice mid-run, a sub-flow's wait
  answered from the inbox, runs that are not saved where this computer asks.
- `__tests__/chat/requireApprovalMetadata.test.ts`: `metadata.requireApproval`.
- `__tests__/chat/conversationPatchStatus.test.ts`: saving the choice during a run,
  the card after a reload.
- `__tests__/frontend/chat/talk/cards.test.tsx`: what a tool wants to do, once or
  always, no with a word to the AI, and where the focus goes afterwards.
- `npm run journey:tool-approval` (`scripts/tool-approval-journey/run.mjs`): the
  whole thing in a browser on a production build, in the `First-use journey`
  job of `verify-full.yml`.
