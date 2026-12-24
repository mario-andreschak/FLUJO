# Second opinions, and guests from other machines

Ask other agents about the chat you are in, without leaving it and without
changing its own agent. The same guests can sit in a [meeting](../feature-map/meetings.md).

## Ask for a second opinion

1. In a chat, press **Second opinion**. In the picker of a chat you can also switch
   from "Switch main agent" to "Second opinion (1 round)".
2. Pick one or more guests: Agents, Personas, Models, or **Fleet & A2A**.
3. Write a question, or leave it empty for a general second opinion.
4. If the job is bigger, tick **Also commission an Ultrateam**.
5. Press **Ask guests (1 round)**.

Every guest reads the chat so far, the newest 24,000 characters of it, and answers once,
on its own. See [What the guests do not get](#what-the-guests-do-not-get). The answers show in a
**Second opinion** card and are added to the chat as messages from that guest, so
the chat's agent knows them from its next turn on. They do not start a turn. While
the chat's agent is working, they reach it at its next step. When the chat is busy with
something else for longer, such as shortening its history, they arrive with the next
round or when the second opinion is next opened.

Each second opinion has its own card with the question you asked, or the time when you
asked none. The newest five, any that still runs and any with text you typed but did not
send stand above the message box, the newest first. The newest, the running ones and those
with an Ultrateam are open; the arrow on a card opens and closes it. Starting an Ultrateam
from a card opens it and brings the team into view. A card shows for every guest of the newest round:

| What happened | What the card shows |
|---|---|
| It answered | The answer, and "Open on <machine>" when another machine gave it |
| It could not | "Could not answer:" with the reason, beside the answers that did arrive |
| It finished without writing anything | "Gave no answer this round" |
| It is still working or waiting | That, with **Stop** at the top of the card |
| You pressed Stop first | "Stopped before an answer". Answers that arrived stay |

When one of several second opinions cannot be read, the others still show their news. The
chat says what went wrong and keeps the last state of that one.

Under the answers you can ask one more round, with or without a new question. This
also works after a stop or a failure: a guest whose turn failed or was stopped then gets
what it missed, including the question. **Open as Meeting** turns the second opinion into
a full meeting; when it has only one guest, the chat's own agent or model joins as "Talk
Host".

### What the guests do not get

- Messages marked **Disabled** (message menu, **Disable message**), with the names of the
  tools they called. This holds for every round of this second opinion, for its Ultrateam
  and for the meeting made from it. With any message disabled, a summary of earlier
  messages that is saved in the chat stays out too.
- The chat's name, which is made from its first message.
- Results and inputs of tools, the steps of an agent inside the chat's agent, and FLUJO's
  own notices.

What counts is what the open page shows as **Disabled** when you ask:

- The mark stays while you look at other chats. After you reload the page or go to another
  page of FLUJO, such as with **Open as Meeting**, it is gone and the message goes out again.
- Disabling a message later takes nothing back: later rounds go on with what the guests
  already have.
- Each message counts for itself. An answer that quotes or repeats a disabled message still
  goes out, so disable that one too. In a chat you split off from this one, a saved summary
  can still tell it, because the mark does not come along. Your question goes out as you
  write it.
- Tool steps that the chat draws together in one row count as one, together with the text
  they belong to. Disable that row and all of them stay out.

When FLUJO cannot make sure that a disabled message stays out, it asks nobody and says what
to do.

This is about what a second opinion hands over. On a normal turn the chat's own agent still
reads disabled messages, and an agent on this computer whose tools can open your chats can
read them there.

## Guests from your other machines

**Fleet & A2A** lists your linked machines with the names, states and offers of the
[Fleet page](./fleet.md). A machine that cannot be asked shows what is wrong and what
to do. The models of a sleeping machine that you already use stay on offer, and
asking one wakes the machine.

Choosing a machine's model or agent adds it to your model list, exactly as "Use
here" on the Fleet page does. One that is already there is offered once, as the
saved model. The guest runs on its own machine, with that machine's tools.

A machine that answers may work for as long as it needs. When nothing came from it
for 30 minutes, FLUJO checks whether it is still there; if not, the round goes on
without it and says so. An answer that was stopped, paused or cut off keeps its text and
ends with "[This answer is not finished: ...]" and the reason.

Only you can bring in a guest from another machine or an A2A agent. Work that a
linked machine started here is refused such a guest, because no machine reaches a
third one through yours.

## A2A guests

Agents that speak the Agent-to-Agent protocol are added by their address in the same
tab. See [A2A: agents of other programs](./a2a.md).

## A team that works for a meeting

**Commission Ultrateam** in a meeting, or **+ Ultrateam** in a second opinion, asks
for a goal and starts a small [Ultrateam](./ultrateam.md): a planner, a builder and a
reviewer. The team's card shows in the meeting, with pause, stop and open. Its accepted
result becomes a report in the meeting and, for a second opinion, a message in the
chat. When a team you ask for cannot start, FLUJO says why at once. **Stop** in the
meeting pauses its teams, also one that is just starting, and continuing the meeting
lets them go on.

The agents in the room can propose a team and vote for it only when you switched that on
for this meeting. It is off by default, and there is no switch for it in the app yet: a
program that starts the meeting sends `policy.ultracode: "on"`, or `ultracode: "on"` for
a second opinion. When a team they voted for cannot start, the reason shows in the
meeting.

## For developers

| Route | What it does |
|---|---|
| `POST /v1/meetings/consult` | Starts a second opinion: `{conversationId, participants, id?, ask?, upToMessageId?, leftOutMessageIds?, ultrateam?, ultracode?}` |
| `POST /v1/meetings/[meetingId]/participants` | Adds one guest between rounds |
| `POST /v1/meetings/[meetingId]/resume` | One more round, with an optional `direction` |
| `POST /v1/meetings/[meetingId]/promote` | Turns a second opinion into a meeting |
| `POST /v1/meetings/[meetingId]/teams` | Starts a team for the meeting; `GET` lists its teams |

`ask` and `direction` take up to 12,000 characters. `upToMessageId` must be a message of
that chat; the guests then read the chat up to it. An own `id` that is already taken gets
409.

`leftOutMessageIds` names the messages the guests must not get, up to 1,000 ids. The
**Disabled** mark is only kept in the open page, so a program has to name them here. An id
that FLUJO does not find in the chat gets 409 and nobody is asked, and so does one whose
text is saved again under another id. An id of a message the chat shows but the guests never
read, such as a step of an agent inside, is accepted.

A participant names exactly one of `flowId`, `personaId`, `modelId`,
`fleet: {machineId, target, targetKind}` (`target` is the `callAs` name of the
machine's offer) or `a2a: {peerId, skillId?}`. A `fleet` participant needs the owner
mark of "Use here" (JSON plus `X-Flujo-Owner-Action: 1`); `personaId` and `a2a` need
a request from this computer.

A `fleet` participant is resolved to a saved Fleet model and runs through the same
path as any chat with one. The `participant:spoke` and `participant:error` events,
and the message in the chat, carry `fleetRun`: the machine and the conversation there.

Code: `src/backend/execution/meeting/chatConsult.ts` (chat in, answers back),
`participantTargets.ts` (who a participant is), `remoteAndModelParticipants.ts` (one
turn), `meetingTeams.ts` (teams), and in the UI `ChatConsultCard.tsx`,
`RemoteAndA2APicker.tsx` and `MeetingTeams.tsx`.
