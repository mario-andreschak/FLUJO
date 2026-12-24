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
older `PATCH` of the chat. Changes of one chat come one after the other.

1. `prepareSetup` makes the wanted setup into fields. All that can fail (an AI
   that is gone, an app that does not answer) fails here, before anything is
   saved.
2. At rest the fields are put in place at once. While an answer is written, or
   waits for a person, they are kept as `nextSetup` in the state of that run. A
   run that is only starting holds the chat before it shows itself, so the change
   watches for both and does it once.
3. When the next answer starts, `takeNextSetup` puts them in place. What belonged
   to the one before goes (`agentWork.ts`): prompts and sessions at the provider,
   tools it was allowed, its way through its steps. The talk stays, and the next
   one reads it as every AI does that takes over a chat.

An agent with memory gets its messages through its own line, so a message for one
settles the change first (`chatForNextMessage`).

Nobody is refused because somebody left. A chat whose AI or agent is gone still
opens, says who is missing, and goes on as soon as somebody else is chosen.

## The record of an answer

`answeredBy` on the first message of an answer says who made it: kind, id, name,
version of the agent, the AIs and who is paid for them, a mark of the
instructions, apps, folder, level and options. It is made when the answer starts
and never changes. FLUJO alone writes it; what a request claims is dropped. It is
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
turns it answered (`messagesOfMemoryAgent`).
