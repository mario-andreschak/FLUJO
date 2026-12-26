# Human step

A Human step stops a flow until a person answers, then lets it go on. Use it when
something should not happen without a person's say: sending an email, paying a
bill, publishing a post, or any answer you want to check first.

While the flow waits, nothing keeps running in the background. The wait is saved,
so it survives a restart of FLUJO.

## The three kinds of Human step

| Kind | What the person does | What the next step gets |
|---|---|---|
| **Approve** | Says yes, or no with a word about what should be different. | Whether it was approved. |
| **Fill in** | Answers a few questions (short or long text, a number, yes or no, pick one, pick several). | The answers, one per question. |
| **Review and edit** | Sees a result, can change it, then sends it on or turns it down. | The changed text (the original is kept too). |

## Example: draft, check, send

1. **AI step:** "Write a reply to this customer."
2. **Human step (Review and edit):** "Check the reply before it goes out." The person
   sees the AI's draft, fixes a word or two and accepts it.
3. **AI step:** "Send this reply: `${var:review.value}`." It sends the text the person
   accepted, not the first draft.
4. **Finish.**

If the person says no, the flow stops with a short message and nothing is sent. If
they also say what should be different, the AI writes the reply again and asks again.

## Add a Human step

Open the agent, then **Add a step → Ask me**. The plus between two steps puts it
exactly there. It starts as **Approve** with a ready-made question you can change,
and like everything on the page it saves by itself.

In the step you choose:

- **Question for the person.** It can use `${var:NAME}`.
- **What should the person do?** Approve, Fill in, or Review and edit.
- **What to show:** the latest answer from the AI (the usual choice) or a saved
  answer from earlier in the run.
- **Questions to fill in** (Fill in only): add, remove and reorder questions. Each
  one has an answer name, an answer type, whether it must be answered, choices for
  the pick types, and a lowest and highest value for numbers.

Under **More options for this step**:

- **Wait up to:** leave it empty and the step waits until somebody answers. Or set a
  limit from 1 minute to 365 days.
- **If the person says no** and, with a limit, **If nobody answers in time**: stop with
  a message, or go on anyway.
- **Name of the saved answer** (`review` unless you change it). Later steps read it
  with `${var:review.value}`, and `${var:review.outcome}` says what happened
  (`approved`, `rejected`, `submitted`, `declined` or `timed_out`).
- **Kind of content** (Review and edit only): say that the content is JSON, and an
  edited value must still be valid JSON.

A short note stands at the step while it cannot run yet, for example while the
question is empty.

## Deadline, and what a no does

A step has a deadline only if you set a wait time. When it runs out, the step counts
as **timed out**. A time-out never counts as a yes.

A no can say **what should be different**, in the field that opens with **Reject**. The
AI that did the work gets these words, does it again, and the step asks again.

A **message in the chat** while the question is open goes to that AI too, but it is
neither a yes nor a no, whatever it says. The step asks again afterwards. To agree,
press **Approve**.

Without such words, a no **stops the run** with a message, and so does a time-out. You can write your
own message for each, or keep the default ("Not approved." and "Nobody answered in
time.").

A no or a time-out can lead somewhere else instead:

- **Draw it on the map.** The step has a red connection point **After a no** and an
  orange one **Without an answer in time**. Connect one to the step that should come
  next, for example "rewrite the draft" after a no. That way is taken for that
  answer, instead of stopping. The point at the bottom is the way **After a yes**. A
  drawn way for a time-out is taken after 7 days when you set no wait time.
- **Or choose Go on anyway** for a no or a time-out. The agent then goes on along its
  plain ways, and you can put a rule on `${var:review.outcome}` on one of them.

The list shows such ways under the step, each with what it stands for.

## How to answer

- **In the chat:** a card under the conversation shows the question, the content and
  the questions to fill in, with buttons to accept or turn it down. It works at phone
  width too. If a sub-flow asked, the card shows in the chat you started.
- **From another app, a script or a phone:** `GET /api/human-tasks` lists waiting
  steps. `GET /api/human-tasks/{requestId}` shows one step, with a `digest` of what
  the person sees. Answer with `POST /api/human-tasks/{requestId}`:

  ```json
  { "action": "approve", "digest": "<digest from the GET>" }
  ```

  Use `submit` with `"value": { ... }` for Fill in, or with the changed text for
  Review and edit. `reject` or `decline` turns it down and needs no digest; add
  `"reason": "<what should be different>"` to let the AI do it again. The
  digest makes sure a yes only counts for exactly what the person saw: if the
  content changed in the meantime, the answer is refused. Sending the same answer
  twice is safe; you get the first receipt back.
- **Scheduled runs:** a step in a scheduled run waits in the same approval inbox as
  other approvals.
- **From an MCP client:** a flow you call as an MCP tool runs saved when it may ask a
  person. An MCP client that uses Tasks sees the task waiting for input, with a form
  for the step; its answer goes to the step, and the task then gets the flow's result,
  even after a restart of FLUJO. Any other MCP call gets a short note right away: the
  flow waits for a person, in which conversation, and how to answer. The flow goes
  on by itself once someone answers.
- **A step of an agent with memory** is answered the same way, but only from this computer.

## Where a Human step can wait

Everywhere a flow runs: a chat, an automation, an MCP client, FLUJO's own
`execute_flow` tool, an agent with memory, and inside a sub-flow. A flow that may ask a person is
always saved, so its wait survives a restart; FLUJO saves such a run even when it
would otherwise not keep it (a sub-flow set not to keep its conversation, or a flow
called as an MCP tool).

- **Inside a sub-flow:** the step waits in the sub-flow's own conversation, and the
  flow that called it waits too. Other sub-flows of the same step finish meanwhile.
  Once the person answers, both go on, and nothing that ran before the step runs
  again. Stopping the outer flow, or sending it a new message, ends the sub-flow's
  step as well.
- **A sub-flow that an AI step calls as a tool** cannot make that AI step wait. The AI
  is told that the sub-flow waits for a person; the sub-flow goes on by itself once
  answered. An ability of an agent with memory that an AI step calls as a tool runs only for that call,
  so a Human step there ends the call with a clear message instead of waiting.
- Anyone who can use this FLUJO can answer.

For how it works inside, see [Human step node (design)](../../architecture/human-step-node.md).
