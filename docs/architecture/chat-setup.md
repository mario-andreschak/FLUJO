# The setup of a chat: who and what answers

There is one kind of chat. What differs is its setup: who answers (an AI, a
saved agent, an agent with memory, a choice list of AIs), the instructions, the
apps, the folder, when a person is asked, and the options of the AI or the step
an agent starts at. Every part can be changed at any time, also to somebody
else who answers. The code is in `src/backend/execution/flow/chatSetup/`.

## What is saved

The stored kinds of chats stayed. A chat holds the fields it always had
(`flowId`, `flowSnapshot`, `modelOverrides`, `requireApproval`,
`personaTargetId`, `personaBehaviorSlotKey`), and:

| Field | What it is |
| --- | --- |
| `chosen` | What those fields cannot say: the apps as they were picked, instructions on top of an agent, the step to start at, the level `matters`, and `newest` when the next answer takes the newest version of the agent. |
| `nextSetup` | A change made while an answer was written or waited for a person. It counts when the next answer starts. |
| `answer` | The record of the answer that is written now, and the message that carries it. |
| `memoryAgents` | The agents with memory that answered here, in that order. |

A chat with a saved agent works with its own copy as soon as it was chosen here,
so an edit of the agent does not change a chat that goes on. What the chat gives
an agent on top (`agentCopy.ts`) can be taken out of the copy again; that is how
FLUJO knows whether the saved agent changed since (`newerVersion`). A chat
without a copy, like every older one, follows the newest version.

Old chats need no migration. A chat written by this version opens in 3.51: the
new fields are ones it does not know, and "no folder" reads there as "no folder
could be read".

## Asking

- `agentOfChat(chat)`: the agent a chat works with. Nothing else decides this
  (`flujo/agent-of-chat-through-helper`).
- `setupOfChat(id, chat)`: the setup the next answer will have, for the page. It
  also says who is `missing`, and whom to offer instead.
- `asNextAnswerFinds(chat)`: the chat with its `nextSetup` in place.

## Changing

`changeSetupOfChat(id, change)` is the only way, for `PATCH …/setup` and for the
older `PATCH` of the chat. Changes of one chat come one after the other. A new
chat gets its setup with its first message (`createChat`).

1. `prepareSetup` makes the wanted setup into fields. All that can fail (an AI
   that is gone, an app that does not answer) fails here, before anything is
   saved.
2. At rest the fields are put in place at once. While an answer is written, or
   waits for a person, they are kept as `nextSetup` in the state of that run. A
   run that is only starting holds the chat before it shows itself, so the change
   watches for both and does it once. Only when the chat asks
   (`level`) also counts for the answer that goes on, from its next tool call
   (#1284, [approval levels](./approval-levels.md)).
3. When the answer has ended, `afterAnswer` puts them in place under the same
   lock. When that did not work, the start of the next answer does it
   (`takeNextSetup`). What belonged to the one before goes (`agentWork.ts`):
   prompts and sessions at the provider, tools it was allowed, its way through
   its steps. The talk stays, and the next one reads it as every AI does that
   takes over a chat.

A change that cannot be saved does not count in memory either (`changeAndSave`):
the chat is as it was and the person hears that it failed.

The kept folder is the project and the path, checked when it was picked. When the
project is gone by the time it counts, the chat has no folder, like every chat
whose project is gone. A folder picked in another way meanwhile replaces it.

An agent with memory gets its messages through its own line, so a message for one
settles the change first (`chatForNextMessage`). An answer that still asks the person
something then goes on without it, as with every new message. It can be busy elsewhere. When
somebody else is chosen before it comes to a message, it still answers that one,
and the chat then goes back to whoever was chosen.

An app that was disconnected falls out of a chat with the next change. Only an app
that is added has to be connected and to answer. An agent with memory works with
the apps on its own page and with no others: which ones it may use is agreed
there and fixed for each task. The instructions of the chat do reach it.

Nobody is refused because somebody left. A chat whose AI or agent is gone still
opens and says who is missing. For an AI that is gone another one answers, as
everywhere (see [Workspace trash](./workspace-trash.md)), and the record names the
one that did; that goes on until the person chooses somebody. For an agent nobody
answers until then. When the chat's own version of an agent needs an AI that is
gone and the saved agent does not, the next answer takes the saved one.

Saving a setup as an agent keeps all of it: the options go into its steps, the
added apps become its own, and Start leads to the chosen first step.

## The record of an answer

`answeredBy` on the first message of an answer says who made it: kind, id, name,
version of the agent, the AIs and who is paid for them, a mark of the
instructions, apps, folder, level and options. The AIs are the ones that answer:
when the chosen one cannot, that is its stand-in. The record is made when the
answer starts and stays as it is from the first message on. FLUJO alone writes it; what a request claims is dropped. It is
no part of what an AI is told.

The line "From here: …" of the page is not stored. It stands where the record of
an answer names somebody else than the one before (`answersOfChat` says which
messages belong to which answer). Changes that no answer ever used leave no line,
and an older FLUJO does not find a message it would send to an AI.

The log of a chat is never written anew, so the record holds no id and no name of
an agent with memory: only its place in `memoryAgents`. The names are put in when
messages are given out. Deleting the agent empties its place, and the chat goes
on with whoever answers now.

A chat in which an agent with memory ever answered may only be opened the way a
chat of that agent may (`isPersonaOwnedConversationState`). Whether its own line
must be used is another question (`isAnsweredByPersona`). It remembers only the
turns it answered (`messagesOfMemoryAgent`). Once somebody else answers, the chat
can be deleted like any other on this computer, and a message the agent was still
to answer goes with it.
