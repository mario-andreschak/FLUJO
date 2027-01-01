# Second opinions

Let another AI read the chat you are in and say what it thinks. You stay in the chat, and
the chat keeps its own AI.

## Ask another AI

Open **More** at an answer from the AI (outside a meeting) and choose **Ask another AI about this**. Whoever you ask reads the
chat up to that message. Press **Ask**, and FLUJO picks the best other AI you have: a favorite
first, then one from another company. An AI on another machine comes last, because that machine
may be off. When you have no second AI yet, FLUJO says so.

To choose yourself, open **Who to ask**: an AI model, an agent or an agent with memory. For
each one you choose, FLUJO offers one more (**Also ask (optional)**). You can also write a question.
Several are asked at the same time, and none sees what the others answer. An AI of
[another machine](./fleet.md) and an [outside agent](./a2a.md) are offered here too once they
are among your AI models.

They give an opinion: they work in the folder of the chat, and read and search there by
themselves. Before anything else, such as changing a file or running a program, they ask you,
with a card in this chat, also when the chat itself is set to "Don't ask". A chat that is set
to "Ask first" makes them ask before everything.

While they work, one line at the end of the chat says who is asked. When they are done it
says "Answer from ...". Your question stands in the chat ("You asked ... for an
opinion"), and below it every answer with the name of the AI. The
chat's AI reads them with your next message; they never start an answer by themselves.

| On the line | What it does |
|---|---|
| **Ask again** | When nobody answered: asks the same ones again |
| **Stop** | Ends it. Answers that arrived stay |
| **Go on** | After a restart: asks those who had not answered yet |
| **Open as meeting** | Goes on as a [meeting](../feature-map/meetings.md) in a chat of its own. When only one was asked, the chat's own AI joins. There you see why somebody could not answer, ask again with a new question and [give work to an AI team](#a-team-that-works-for-a-meeting) |
| **Put away** | Takes the line away. The answers stay in the chat |

The line goes by itself with your next message.

There is no time limit. FLUJO waits until everybody has answered or you press **Stop**. When
a machine or an outside agent cannot be reached, the line says so and FLUJO keeps trying.

After a restart of FLUJO it goes on by itself: answers that arrived stay, and whoever had not
answered yet is asked again. Three guests wait for your **Go on** instead, because they
may already have changed something and must not do it twice:

- an AI that was using a tool that changes something when FLUJO ended (one that still waited
  for your yes to that tool goes on with your answer);
- an agent that had already used such a tool for this answer;
- an agent with memory that was already answering. One that was still busy with something else
  is asked as soon as it is free.

## What they read

They read the chat as text, the question it began with and its goal. A chat that is longer
than half of what an AI can hold keeps its beginning, FLUJO's summary of the older part and
the newest messages, and the text says how many messages are missing in between.

**Ask again** and **Go on** also give them what was written in the chat since they were asked,
as much of it as they can still hold.

They do not get:

- **Messages you left out** (message menu, **Leave out for the AI**), with the names of the
  tools they called. While any message is left out, a summary written into the chat stays out
  too.
- The chat's name, which is made from its first message.
- What tools answered, the steps of agents inside the chat's agent, and FLUJO's own notices.

The mark ("The AI does not see this message") is saved with the chat. It stays after you
reload the page, open the chat on another device or restart FLUJO, and it comes along when you
branch a chat. From then
on the chat's own AI does not read the message either. Two things to know:

- Leaving a message out later takes nothing back from somebody who has already read it.
- Each message counts for itself. An answer that repeats it still goes out, so leave that one
  out too.

## From your other machines

**From another machine**, where you choose who answers in a chat or connect an AI, lists your
linked machines with what they share. A machine that cannot be asked shows what is wrong and
what to do. The AI models of a sleeping machine that you already use stay on offer, and asking
one wakes the machine.

Choosing an AI or agent of a machine adds it to your AI models, exactly as "Use here" on the
Machines page does. It runs on its own machine, with that machine's tools. Its answer has **Open
on ...** to see the whole work there. When the machine is switched off or loses its connection
in the middle, FLUJO waits for it and asks the same question again as soon as it is back.

Only you can bring in somebody from another machine or an outside agent. Work that a linked
machine started here cannot, because no machine reaches a third one through yours.

## A team that works for a meeting

**Give work to an AI team** in the details of a meeting asks for the job and starts a small
[AI team](./ultrateam.md): a planner, a builder and a reviewer. The team shows in the meeting,
with pause, stop and open. Its accepted result becomes a report in the meeting and, for a
second opinion, a message in the chat. When a team cannot start, FLUJO says why at once.
**Stop** in the meeting pauses its teams, also one that is just starting, and continuing the
meeting lets them go on.

The agents in the room can propose a team and vote for it only when this is switched on for
the meeting. It is off, and there is no switch for it in the app yet: a program that starts
the meeting sends `policy.ultracode: "on"`, or `ultracode: "on"` for a second opinion.

## For developers

| Route | What it does |
|---|---|
| `POST /v1/meetings/consult` | Starts a second opinion: `{conversationId, participants?, id?, ask?, upToMessageId?, ultrateam?, ultracode?}`. Without `participants` FLUJO picks the other AI; there is none: 409 with `code: "no_other_ai"` |
| `PATCH /v1/meetings/[meetingId]` | `{putAway: true}` takes the line out of the chat; asking again brings it back |
| `PATCH /v1/chat/conversations/[conversationId]/disabled-messages` | `{messageIds, disabled}` saves which messages the AI does not see |
| `POST /v1/meetings/[meetingId]/participants` | Adds somebody, also while the meeting goes on |
| `POST /v1/meetings/[meetingId]/resume` | Asks once more, with an optional `direction` |
| `POST /v1/meetings/[meetingId]/promote` | Turns a second opinion into a meeting |
| `POST /v1/meetings/[meetingId]/teams` | Starts a team for the meeting; `GET` lists its teams |

`upToMessageId` must be a message of that chat; the chat is then read up to it. An own `id`
that is already taken gets 409.

A participant names exactly one of `flowId`, `personaId`, `modelId`,
`fleet: {machineId, target, targetKind}` (`target` is the `callAs` name of the machine's
offer) or `a2a: {peerId, skillId?}`. A `fleet` participant needs the owner mark of "Use here"
(JSON plus `X-Flujo-Owner-Action: 1`); `personaId` and `a2a` need a request from this
computer.

`fleet` and `a2a` participants are resolved to a saved AI and run through the same path as a
chat with it. The `participant:spoke` and `participant:error` events, and the message in the
chat, carry `fleetRun`: the machine and the conversation there.

Code: `src/backend/execution/meeting/chatConsult.ts` (chat in, answers back), `anotherAI.ts`
(which AI is picked), `participantTargets.ts` (who a participant is),
`remoteAndModelParticipants.ts` (one turn), `meetingTeams.ts` (teams),
`src/backend/execution/flow/disabledMessages.ts` (the mark), and in the UI
`src/frontend/chat/talk/places/AskSheet.tsx`, `src/frontend/chat/talk/cards/SecondOpinions.tsx`,
`src/frontend/components/Chat/RemoteAndA2APicker.tsx` and `src/frontend/chat/details/meeting/TeamsOfMeeting.tsx`.
