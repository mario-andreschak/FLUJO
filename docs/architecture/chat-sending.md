# Sending a message

Sending is a small step of its own: FLUJO writes the message down, says that it
has it, and is done. The work of the agent begins afterwards and belongs to
nobody's request. A page that is closed, a cut connection or a restart never
costs a message, and no message arrives twice.

These routes are for the chat page (`src/shared/types/chatPage.ts`). Other
programs use `/v1/chat/completions`. Both can be used in the same chat.

| Request | What it does |
| --- | --- |
| `POST /v1/chat/conversations/{id}/messages` | Takes a message. With `setup` the chat is made with its first message. |
| `PATCH …/messages/{clientId}` | Changes a message that waits, or sends one that failed again |
| `DELETE …/messages/{clientId}` | Takes a waiting message back |
| `POST …/stop` | Ends the work the person saw |
| `GET …/open` | Everything a window needs to show the chat, at one moment |
| `GET /v1/chat/stream` | Everything that changes: the list, what needs the person, one chat |
| `PUT /api/chat/attachments/{id}` | Brings a file before its message is sent |

## Once, and in order

The page makes the id of a message (`clientId`) and the id of the chat. The id
of the message is its id in the talk too. So FLUJO can always tell what it has:
the message waits, it stands in the talk, or it was taken back. The same request
made again changes nothing and gets the same answer.

One request after the other changes what waits in a chat (`inOutboxLane`).
Whoever needs the chat's execution lock as well takes that lock first.

## Where a message waits

`db/chat-outbox/<chat>.json` holds the messages of a chat that wait or failed
(`chatOutboxStore.ts`). It is written whole or not at all, and exists only while
it holds something. It is its own small file, and not a line in the chat's log,
because then one write decides whether a message is safe, a chat whose log
cannot be written for a while still takes messages, and after a restart the
folder says which chats have something to do. The file moves to the trash with
its chat.

The talk alone says that a message was delivered. A message leaves the file only
after its line in the log is safe. When FLUJO ends in between, the message is in
both, and opening the file drops it there.

A file that is damaged is set aside once, beside its place, and a ticket tells
the person. The chat goes on without what waited in it. Stop and deleting never
depend on this file.

## Whose turn it is

`chatDelivery.ts` brings messages to the agent:

- A message for `now` goes to the agent that works, which takes it at its next
  step. When nobody works, it starts the work. A run that works already cannot
  take a message with skills or with what an app shows, nor one from a linked
  machine with fewer rights than the run has. Such a message waits for work of
  its own, and newer ones do not wait for it.
- A message for `after` starts the next work when this one has ended. Several go
  out one after the other. One that is written just when the agent has ended goes
  behind those that wait.
- While the agent asks the person something, only a message for `now` that was
  written after the question goes on without the answer. It ends the question,
  also while the run still waits for it.
- After Stop, and after an error, everything that waits stays until the person
  says something: `now` on that message, or a new one. Stop holds from the
  moment it is pressed, also for a message whose work has not begun yet.
- The messages behind one that failed wait until the person sends that one again
  or takes it back.
- After a restart every chat with a message that waits is looked at once, and the
  same rules hold: what waited behind Stop or an error stays, and what the person
  sent after it goes out.
- A message goes to whoever is chosen for the chat when its turn comes
  (`chat-setup.md`). When the agent with memory of the chat was deleted,
  everything waits until somebody else is chosen, and then goes out by itself.

When every place for work is taken, a message waits for one, without an end. A
message the agent could not take is `failed`; what went wrong stands in the log.
Files are read before the turn of their message comes, so nobody waits for them.
A corrected message takes its files along: they are copied from the chat they are
in, also into another version of it.
When something cannot be read or saved for a moment, the messages of the chat
are looked at again by themselves, with growing pauses of at most a minute
(`keepAt`). A damaged file of the chat is not such a moment: it is copied once,
and the messages wait until the person does something or FLUJO starts again.

Stop waits only for an agent that has the message already, never for a file that
is still read or for work somewhere else. Where an agent with memory asked
something and nobody works any more, after a restart or because the chat was put
aside to save memory, Stop closes the chat itself (`endStandingPersonaRun`).

An agent with memory has an inbox of its own, for everything that is asked of it
anywhere (`personaChatDelivery.ts`). A message goes there when its turn in the
chat has come, and stands in both until it stands in the talk. So Stop, a change
and taking it back work until the agent begins with it, also while it works
elsewhere or is switched off. A message sent again after a failure gets a new
place there. When somebody else is chosen for the chat while a message lies
there, the agent still answers that one. After a restart the one who is chosen
then answers it, and only that one: the message leaves the inbox of the other
agent, unless it has begun with it. Whether such an agent hears a message for
`now` while it works is set at the agent; when it does not, the message goes first
afterwards.

Two FLUJO on one data folder share what waits. A message written in one while the
other holds the messages of the chat is added to that one's file, and goes out there. When that
FLUJO is gone, the other one takes the messages over
(`goes-on-by-itself.md`).

The work is done for the person who sent the message and with the rights of the
machine it came from, also after a restart.

## Agents write too

`writeToAgent` puts the message of another agent into the same outbox: the
result of a workflow, a message to a helper that has ended, and the answer of
that helper, also when it could not finish. It counts as `now`, with three
differences: it does not take the place of an answer the agent waits for, it
does not end a Stop, and a result does not wake an agent whose work had failed.
The page hears of it when it stands in the talk. Until then it is not among the
messages that wait, because the person did not write it and cannot change it.

An agent with memory works under its own protection. The helpers of its workflow
belong to a chat beside its own (`createChatBeside`), with its AI and its apps
but without its memories. The result comes to the agent like any other message.

## Files

A file comes first, under an id the page makes. The answer names it and says what
the AI will get of it. Files of any size come in parts through
`/api/uploads/{id}`; the same request without a body then names them. With its
message a file moves to the files of the chat and stays there as long as the
chat. The server reads it when the message goes out. The AI gets more than the
person wrote: the text of the file, the skills, the time. The message keeps the
person's own words beside it (`written`), and every page shows those.

## What goes wrong

| Answer | Meaning |
| --- | --- |
| 400 | The message is not complete, or a file named in it never arrived |
| 404 | No such chat, and nothing that says how to make it; or no such message; or the `setup` names an AI, agent or app that is gone |
| 409 | The agent has the message, so it can no longer be changed or taken back |
| 410 | The chat was deleted. Also when it was deleted before its first message came |
| 507 | The disk is full. Nothing was saved |

## One stream, one opening

Every change of a chat has a number, from the same counter as the lines of its
log: what is said, what waits, how the chat is set up. Changes beside the talk
leave no line in the log, so their numbers can be given again after a restart;
`hello` names the server's life for that reason (`chat-page-state.md`).

Every device hears what waits for the person, but what a Persona asks is told
only at the computer that runs FLUJO.

`executionEventBus.follow` hears all of them, in order. A rewrite of the talk
with very many lines is one word, `chat-reset`.

`GET …/open` listens while it reads the parts of the chat. What happens
meanwhile goes into the answer, so its numbers hold for all of it. When the setup
of a chat changes, the windows that show it get the whole new one (`tellSetup`).

A page of messages may cut a turn with thousands of steps. Every message file
notes what it adds to its turn, so the page can say how that turn began and ends
(`begin`, `end`) without reading it.

## Checks

- `__tests__/chat/chatPageAgreement.test.ts`: the agreement between page and
  server. Every test runs against the stand-in with which the page is tested and
  against FLUJO itself.
- `__tests__/chat/sendingIsSafe.test.ts`: the connection cut at every step of 100
  messages, two senders, restarts, Stop, deleting, a full disk, a damaged file,
  files, several people, and the way of other programs beside this one.
- `__tests__/chat/sendingToMemoryAgent.test.ts`: agents with memory, whether or
  not they may be interrupted, and Stop.
- `__tests__/chat/memoryAgentSwitchedOff.test.ts` and
  `__tests__/chat/memoryAgentWorksElsewhere.test.ts`: what waits for them.
- `__tests__/chat/memoryAgentAsksAndChanges.test.ts`: agents with memory that ask
  something, get work back, are chosen, or are deleted.
- `__tests__/chat/memoryAgentGoesOn.test.ts`: agents with memory after a restart, after
  the computer slept, and with a used-up plan.
- `__tests__/chat/agentsWriteToEachOther.test.ts`: helpers and workflows.

`__tests__/helpers/realChatServer.ts` runs the real routes behind a real
connection that a test can cut. Only the AI is played.
