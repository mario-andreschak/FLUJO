# Second opinions

Let another AI read the chat you are in and say what it thinks. You stay in the chat, and
the chat keeps its own AI.

## Ask another AI

Press **Ask another AI** beside the name of the chat's AI. FLUJO picks the best other AI you
have: a favorite first, then one from another company. An AI on another machine comes last,
because that machine may be off. When you have no second AI yet, FLUJO says so and shows
where to connect one.

To choose yourself, press the arrow beside the button (**Choose who to ask**). You can write
a question and pick one or more: an agent, an agent with memory, an AI model, an AI or agent
of [another machine](./fleet.md), or an [outside agent](./a2a.md). Several are asked at the
same time, and none sees what the others answer.

While they work, one line above the message box says who is asked. When they are done it
says "Answer from ...", and the answers are in the chat as messages, each with its name. The
chat's AI reads them with your next message; they never start an answer by themselves.

| On the line | What it does |
|---|---|
| **Show** | Opens the answers. For somebody who could not answer you see why |
| **Ask again** | Asks the same ones again, with a new question if you like. They know the chat as it was when you first asked, so write what is new |
| **Stop** | Ends it. Answers that arrived stay |
| **...** → **Open as meeting** | Goes on as a full [meeting](../feature-map/meetings.md). When only one was asked, the chat's own AI joins |
| **...** → **Start an AI team** | Lets a team [do the job](#a-team-that-works-for-a-meeting) |
| **x** (**Put away**) | Takes the line away. The answers stay in the chat |

There is no time limit. FLUJO waits until everybody has answered or you press **Stop**. When
a machine or an outside agent cannot be reached, the line says so and FLUJO keeps trying.

After a restart of FLUJO it goes on by itself: answers that arrived stay, and whoever had not
answered yet is asked again. Three guests wait for your **Ask again** instead, because they
may already have changed something and must not do it twice:

- an AI that was using a tool that changes something when FLUJO ended;
- an agent that had already used such a tool for this answer;
- an agent with memory that was already answering. One that was still busy with something else
  is asked as soon as it is free.

## What they read

They read the chat as text, the question it began with and its goal. A chat that is longer
than half of what an AI can hold keeps its beginning, FLUJO's summary of the older part and
the newest messages, and the text says how many messages are missing in between.

They do not get:

- **Messages you disabled** (message menu, **Disable message**), with the names of the tools
  they called. While any message is disabled, a summary written into the chat stays out too.
- The chat's name, which is made from its first message.
- What tools answered, the steps of agents inside the chat's agent, and FLUJO's own notices.

The **Disabled** mark is saved with the chat. It stays after you reload the page, open the
chat on another device or restart FLUJO, and it comes along when you split a chat. From then
on the chat's own AI does not read the message either. Two things to know:

- Disabling a message later takes nothing back from somebody who has already read it.
- Each message counts for itself. An answer that repeats a disabled message still goes out,
  so disable that one too.

The page draws an answer and the tool steps that belong to it as one row. Disable that row
and all of it stays out.

## From your other machines

**Other machines** lists your linked machines with what they share. A machine that cannot be
asked shows what is wrong and what to do. The AI models of a sleeping machine that you
already use stay on offer, and asking one wakes the machine.

Choosing an AI or agent of a machine adds it to your AI models, exactly as "Use here" on the
page Machines does. It runs on its own machine, with that machine's tools. Its answer has **Open
on ...** to see the whole work there. When the machine is switched off or loses its connection
in the middle, FLUJO waits for it and asks the same question again as soon as it is back.

Only you can bring in somebody from another machine or an outside agent. Work that a linked
machine started here cannot, because no machine reaches a third one through yours.

## A team that works for a meeting

**Start an AI team** in a meeting or on a second opinion asks for the job and starts a small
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
| `PATCH /v1/chat/conversations/[conversationId]/disabled-messages` | `{messageIds, disabled}` saves the **Disabled** mark |
| `POST /v1/meetings/[meetingId]/participants` | Adds somebody between rounds |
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
`ChatConsultCard.tsx`, `ChatTargetSelector.tsx`, `RemoteAndA2APicker.tsx` and `MeetingTeams.tsx`.
