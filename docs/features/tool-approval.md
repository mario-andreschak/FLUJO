# Tool approval

## Overview

**How much it may do on its own**, below the text of the message box, is the one
approval setting of a chat. With **Ask first**, every tool call waits for a yes
or a no before it runs. With **Don't ask** (the default, and what older chats
without the setting get), tool calls run right away.

## What the person sees

- **Ask first:** each tool call shows a card in the chat that asks in plain
  words, for example "Run this command?", and shows the whole call. **Allow**
  runs it, **Don't allow** does not. The AI then gets the fixed answer
  `tool denied`, never a reason.
- **Several calls at once:** each call is decided on its own. The AI continues
  only after every call of that batch has an answer.
- **Don't ask:** no card, no pause.
- **Choosing "Don't ask" while cards are open** does not run them. They still
  need a click, or the run can be stopped.
- **Changing it while the agent works** is saved at once and applies from the
  agent's next tool call. Calls already on a card keep waiting.
- **Reloading the page or restarting FLUJO** brings the card back, also while an
  agent that runs its own tools (Claude, Codex, Antigravity, a sub-flow) waits.
- **Saving the setting failed:** the box shows the saved setting again and the
  chat says "The new settings of this chat were not saved. The old ones are
  back." Nothing else appears on success.
- **Everywhere:** the chat stands under "Needs you" in the list, the question
  shows on Start and can be answered there, and the title of the browser tab
  counts it.
- **Keyboard and screen readers:** the question is read out when it appears, and
  every button works with Tab and Enter.

Approval is never remembered for a tool, server, folder or later call.

## Where the setting comes from

The saved setting of the conversation is the only source:

- The chat saves it when it changes, and it goes with the first message of a new
  chat.
- `/v1/chat/completions` takes `metadata.requireApproval` as `"true"` or
  `"false"` (the JSON booleans work too). A value saves that choice for this run
  and the ones after it. **Left out, the conversation's saved setting applies**;
  a new conversation starts with approval off. Any other value is refused with
  `400 invalid_require_approval`. Before #1284 a request that left it out ran
  tools unasked and switched the saved box off.
- A run reads the setting each time it accepts a batch of tool calls, and an
  agent that runs its own tools reads it before each call, so a change saved
  mid-run applies from the next batch. While such a save is still being written,
  the next batch asks.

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

The gate code is `src/backend/execution/flow/toolApprovalGate.ts` and runFlow's
pause. The lint rule `flujo/single-tool-approval-gate` fails when other code
reads the setting with another default, adds a new place that answers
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
  the saved batch. If FLUJO stopped while an approved tool was running, the call
  is not offered again; the conversation shows the interruption on its error
  line and the AI reads that the tool was interrupted. An attempt that failed
  half way is settled the same way at once, with the result "This approved tool
  call was interrupted … so FLUJO did not run it again".
- This is stored in the shape every FLUJO version reads (the call is no longer
  in the waiting batch), so going back to an older version cannot run such a
  call a second time either. A conversation saved by an older version, where an
  interrupted call still waits, is settled as interrupted on the next Approve.

## Automations and the approval inbox

An automation sets the gate once, when it creates its conversation:
`approvalPolicy: auto` means off, `pause` and `fail` mean on. After that the
conversation's saved setting decides.

| Run | A call that needs approval |
|---|---|
| `approvalPolicy: pause` | Waits in the approval inbox (`GET /api/approvals`) |
| `approvalPolicy: fail` | The run fails with `approval_required`. The tool does not run. |
| Any other run that is not saved | The run fails with `approval_required`. The tool does not run. |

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

The checkbox is a choice for one conversation. A flow author can also state
what must never run unasked, in the Process step:

- `requireApprovalFor`: a list of MCP tool names. Calls to them in this step
  always wait for a person.
- `requireApprovalForWrites`: `true` makes every MCP tool in this step wait
  unless its server marks it read-only (`readOnlyHint: true`). A tool with no
  hint counts as one that can change data. In the step editor this is the
  switch **Ask a person before tools that can change data**.

A step rule can only add to the checkbox. With the checkbox on, every call
still asks. When only some calls of a batch need approval, the others run
first and the run then waits for the rest. The rule uses the same gate as the
checkbox, so it also asks live inside a sub-flow. A tool a server wrongly marks
read-only does not wait, because the hint comes from the server.

## Not part of the approval decision

- Persona Behavior rules (`behaviorRules`): they decide which abilities a
  Persona has, never whether a call may run.
- Saved "always allow" or "always deny" decisions, per-tool `autoApprove`,
  protected-folder rules or default policies by tool, server or path. These
  were removed in commit `9c99e755` (#438) and must not come back.

## Design and tests

- Design: [single-gate proposal](../architecture/tool-approval-single-gate-proposal.md)
- `__tests__/flow/toolApprovalGate.test.ts`: live waits, the 30-minute end, no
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
  when a request says nothing, ticking and unticking mid-run, a sub-flow's wait
  answered from the inbox.
- `__tests__/chat/requireApprovalMetadata.test.ts`: `metadata.requireApproval`.
- `__tests__/chat/conversationPatchStatus.test.ts`: saving the box during a run,
  the card after a reload.
- `__tests__/frontend/components/ToolApprovalCard.test.tsx`: names, arguments,
  the region and its read-out line.
- `npm run journey:tool-approval` (`scripts/tool-approval-journey/run.mjs`): the
  whole thing in a browser on a production build, in the `First-use journey`
  job of `verify-full.yml`.
