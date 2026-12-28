# Waiting for a person

A run can ask a person three things: a **question** with options, a **form** or
link of an app (MCP elicitation), and the **approval** of a tool call. A
**Human step** of a flow is a fourth, described in
[human-step-node.md](human-step-node.md).

None of them ends by itself. A question, form or approval is saved with its
chat before the person sees it, and ends only when somebody answers, says "don't
answer", stops or deletes the chat, takes this part out of the chat, or writes a
new message instead. A new message ends what the chat waits for, also while its
run still waits: the run goes on without the answer and reads the message next.

## Who waits, and how

"Parked" means that no process waits any more. The chat keeps what it asked and
the tool call that asked stays open in its history. The answer becomes the
result of exactly that call, and the run goes on in a new turn from the saved
history.

| Who asks | While FLUJO runs | After a restart |
| --- | --- | --- |
| An AI that uses FLUJO's own tool loop (API keys, local models) | An approval pauses the run at once; nothing keeps running. A question or form waits inside its tool call. | The approval is still there. A question or form is parked. |
| Claude, Codex and Antigravity with their own tool loop | The program waits in its tool call, with its own time limit switched off or at its maximum. If it lets go of the call anyway, the chat is parked. | Parked |
| A helper (a sub-flow step, or an agent an AI calls as a tool) | The helper asks in its own chat, and the chats that wait for it show the same card. They wait as long as the helper. | The answer goes to the helper. Its result becomes the result of the parent's call or step, and the parent goes on. |
| A Persona | Like the AI it uses. As soon as it has work for another chat, a task or an automation, its Activity waits and it does that. What comes after the question in the same chat waits for the answer. | Its Activity waits. The answer resumes it through the dispatcher. |
| An agent in a meeting, or one that gives a second opinion | The meeting waits for that turn | FLUJO takes the round up again and that turn waits on (`questionOfGuest.ts`). The answer becomes the result of the saved call, the turn goes on from there, and what it says comes into the chat or the meeting. A meeting then waits for the person to go on. When FLUJO ended while an allowed tool ran, nobody knows whether it did its work, so the person is asked instead of running it again. |
| An automation, a flow an outside app or another agent (A2A) started, or the upkeep of an agent's memory | Nobody watches it, so its run ends at once when it only waits. Its next start and the app do not wait for the person. A form still waits inside its tool. | Parked already |
| A Human step | The run pauses at once; nothing keeps running | Still there |
| Work beside a chat (a workflow, an AI team) | Waits, and is listed like the others | The work itself is saved. It goes on and asks again under the same id |
| An AI program that asks for a permission of its own | The program waits; the question is saved with the chat | Parked. A yes counts for the call the AI makes again |
| An app that wants to give an AI new skills | Like the approval of a tool, also in a run nobody watches: it waits as an open matter | Parked. A yes allows the skills and the chat goes on |

Waiting needs a saved chat. FLUJO therefore saves the run of a flow that has a
Human step, a step that may ask questions or a step that needs approvals, also
when it would otherwise not keep it (`flowMayWaitForPerson`), and a helper as
soon as it asks. Only a run that has no chat at all goes on without an answer and
reports its question to the owner.

## How it works

- **The record.** `SharedState.pendingInputs` holds what a chat waits for, and
  `pendingInputAnswers` the answers its history does not show yet
  (`src/backend/execution/flow/pendingInputs.ts`). A chat that waits for a
  helper has the same matter with the helper's name on it.
- **Asking.** The tool that asks saves the matter first and shows the card
  after. If that save fails, the person is asked all the same and FLUJO saves the
  chat again until the disk takes it.
- **Answering.** Every way to answer (the card in the chat, the approval inbox,
  `/api/needs-you`, an outside app) goes through `answerPendingInput`
  (`src/backend/services/pendingInputs/answerPendingInput.ts`). While the program
  that asked lives, it gets the answer directly. Otherwise the answer is written
  into the history and the run goes on. The person gets the reply as soon as the
  answer is taken; an approved tool of such a chat works on after it.
- **A Persona that has no time.** While it works on something else, or is turned
  off, the answer is taken all the same: it stands in the chat at once
  (`withRightAtRest`), and the Persona goes on with it when it is done there. A call
  that was approved meanwhile does not run without it. It makes the call again, and
  nobody is asked twice.
- **When the answer cannot be saved.** On a full disk an approved tool does not
  start before its start is saved: the approval stays open and can be given
  again. Every other answer counts, and FLUJO saves the chat again until the disk
  takes it. A run that cannot start again with its answers ends with the reason, and
  the same answer given again starts it once more.
- **Only once.** The first answer counts. A second one gets the first one back.
  FLUJO runs an approved call of a parked chat once and gives its result to the
  AI. A call that was asked for from inside another tool (a code-mode program,
  for example) is gone with that tool. The AI is told so, and the same call
  passes once without asking again.
- **When the tool had gone on.** After a restart the AI reads that the tool did
  not finish, and what the person answered to it. It never reads the answer as
  the result of a tool whose end nobody knows.
- **Long calls.** A tool call that runs for a while answers the AI "still running",
  and ends with the run. That does not happen while the person is asked something, also
  not by another call of the same step (`handedBackToolCalls.ts`).
- **FLUJO's own tools.** `fleet_copy` asks before keys leave this computer. The tool
  reaches FLUJO as a request that names only its run, so the open call is looked up
  there (`toolCallInFlightOf`) and the question is saved with it.
- **Time limits.** The time limit of a tool stands still while its app waits for
  a person, and starts again each time the tool reports progress. A link an app
  needs before its tool can run belongs to that call, so it is saved with it.
- **Memory.** When FLUJO has no room for another run, it parks the chat that has
  waited longest (`runParking.ts`). A chat gives way only when nothing else goes
  on in it: no other tool, no helper that works. A chat with an open form can
  give way too; its tool has to be called again then, and the AI is told what the
  person filled in.
- **Restart.** A chat that was saved while it waited is parked by the next FLUJO
  (`interruptedRun.ts`). What else it did when FLUJO was closed goes on too, and a call
  that may have happened asks the person whether it did:
  [Work goes on by itself](goes-on-by-itself.md).
- **Its turn.** An answer counts for the chat as it is when nothing else changes it any
  more, not as it was when the answer came in (`findMatter`). A look after the start can
  take the chat over in between.

## One list of everything that waits

`GET /api/needs-you` lists every open question, form, approval and Human step of
all chats, helpers, Personas, meetings and automations. An entry keeps its `id`
until it ends. `POST /api/needs-you/{id}` answers it with one of its `actions` and
replies with the answer that counts. A chat a person leads whose work ended with an
error is an entry too (`{chat}~ended`): `retry` begins the same turn again with all
the chat has, without a new message, and `put-away` leaves it at that
(`endedChat.ts`). An error that was there before FLUJO asked about errors does not
begin to ask: its chat only says so itself. `retry` also works for a chat that was stopped, or that failed and
asks nobody, such as the run of an automation. The shapes are `Matter`, `MattersAnswer` and
`AnsweredMatter` in `src/shared/types/chatPage.ts`. The list and the reply carry
the number of the last change of this list, and a window hears every change after it
(`chat-sending.md`). When FLUJO is open to other devices, both work
there like the chats do; what a Persona asks stays at the computer that runs
FLUJO. What waits on the linked machines stands in the same list
([fleet.md](../features/fleet.md), "What needs you on your other machines"). A
receipt keeps the machine the answer came from, so a second answer is told `by`
whom the first one was given. The list reads no messages, only the state of the chats that wait. What a person wrote into a form is not kept with
the chat, so a second answer to a form only gets the first one's `action`.

## Limits that are left

- An app that runs its work as an MCP task decides how long the task lives. The
  form ends with the task. In a run nobody watches, such a task gets no answer.
- An approval that an API model's chat holds and that is answered on the card in
  the chat leaves no record of its answer: a second answer finds nothing waiting.
