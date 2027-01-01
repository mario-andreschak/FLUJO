# Outside agents: agents of other programs

An agent that runs in another program can answer in your chats like every AI you have in
FLUJO, and other programs can ask your FLUJO agents. Between two FLUJOs, use
[linked machines](./fleet.md) instead: they keep their tools and can open each other's work.

For developers: both directions speak the A2A protocol (Agent-to-Agent) in versions 1.0 and
0.3. FLUJO takes the first address on the agent's card whose version it speaks, and reads the
card again when the agent was updated to the other version.

## Connect an agent of another program

1. Open **Machines** and choose **Connect an agent of another program** in the "…" beside the search.
2. Enter the address that the other program or its maker gives you, and an access key if the
   agent asks for one.
3. FLUJO reads what the agent is and can do and saves it. Connecting the same address again
   updates it and keeps its key and the name you gave it.

When the agent answers at another address than the one you typed, FLUJO names that address and
asks you first. Until you agree, nothing is sent there. The access key is saved encrypted.
FLUJO warns you when the address is not encrypted (`http`) and the key could be read on the way.

The agent is then one of your AI models. You can

- **chat with it**: choose it in the picker of a chat under **AIs**, or pick one of its skills under **Connect another AI → From another machine → Agents of other programs**;
- **[ask it for a second opinion](./second-opinions.md)** or invite it to a **meeting**, as a
  whole or for one of its skills;
- **use it in an agent's step** or an automation.

It keeps one conversation per chat and step: each turn sends only what is new, and everything
again when you changed an earlier message or the agent forgot the conversation. It gets no
tools from FLUJO. When it asks something back, you see the question and your next message
answers it.

Pictures and other files go along when the agent's card says that it takes files of that kind.
An agent that takes no PDF files gets their text, and one that takes no sound gets what a
recording says, when FLUJO can write that down. What stays out is named under the answer, and
the agent is told too. Pictures and files that the agent sends back appear in the chat.

An outside agent may work for as long as it needs. FLUJO follows its task until it is done or
you press **Stop**; Stop also tells the agent to cancel it. When the agent cannot be reached,
FLUJO says so and keeps trying. After a restart of FLUJO it picks up the task that was running
instead of asking twice.

**Check now** asks the agent again who it is. **Delete** (in its "…" menu) also removes its AI models; an answer
that is being written goes on to its end. An AI model that another one still needs stays, and
FLUJO names it.

FLUJO's own agents have two tools for this: `a2a_agents` lists or connects outside agents, and
`a2a_invoke` asks one and waits until it is done. Work that a linked machine started here
cannot use outside agents.

## Let other programs ask FLUJO

| Address | What it is |
|---|---|
| `/.well-known/agent-card.json` | FLUJO's card: one skill per saved agent, and per AI model while "Other programs may use your AI models directly" is on |
| `/v1/a2a` | The JSON-RPC endpoint; `?agent=<id>` limits it to one agent |

The card names the address the caller used, so it also works from another machine and behind
a proxy. The endpoint supports `message/send`, `message/stream`, `tasks/get`,
`tasks/resubscribe` and `tasks/cancel`, which version 1.0 calls `SendMessage`,
`SendStreamingMessage`, `GetTask`, `SubscribeToTask` and `CancelTask`. The name of the method
decides in which version FLUJO answers; another version in the `A2A-Version` header is refused
with error -32009. The same network, sign-in and workspace-lock settings as for the rest of
`/v1` decide who reaches it. A page of another website needs your permission first:
[Use FLUJO from a web page](../start-here/network.md#use-flujo-from-a-web-page).

- Without a choice, the built-in FLUJO agent answers. A caller picks another one with its id
  from the card, in `metadata.skillId`, or by asking `/v1/a2a?agent=<id>`.
- A model that is called directly answers without FLUJO's tools.
- The same `contextId` continues the same conversation. Each new message is a new task: leave
  `taskId` out. The same message sent again (same `taskId` and `messageId`) gets the task it
  started.
- `message/send` answers when the task is done, or at once with `blocking: false`
  (`returnImmediately: true` in version 1.0). A task goes on when the caller's connection ends;
  `tasks/get` and `tasks/resubscribe` find it again, and only `tasks/cancel` ends it.
- A caller cannot approve a tool or answer a question of the agent. The task then fails and
  says that it needs a person in FLUJO.
- A task that ends without an answer is reported as failed, never as an empty answer.
- Tasks and conversations belong to the caller that started them: a linked machine, a
  signed-in person, an access key, or else this computer. Another caller that guesses an id
  finds nothing.
- A finished task never changes again. Older finished tasks are packed instead of deleted, so
  sending the same task id again returns its saved result. After a restart, a task whose answer
  was already saved in its conversation recovers that answer. A task that was still running is
  reported as failed, with that reason, so nobody waits for it forever.
- A message may contain text, data and files: pictures (PNG, JPEG, WebP, GIF), PDF, sound (MP3,
  WAV) and text files. The file itself has to be in the message; FLUJO does not fetch it from an
  address. Another kind is refused with error -32005, which names the kinds FLUJO takes.
- An answer is text. Pictures that a FLUJO agent makes are not sent back, and there are no push
  notifications.
- An AI model of another machine is never offered: only the person at this FLUJO uses those.

## For developers

- `GET` and `POST /api/a2a/peers`, `GET`, `PATCH` and `DELETE /api/a2a/peers/[peerId]` and
  `POST /api/a2a/peers/[peerId]/invoke` manage and call the saved agents. Every write needs
  JSON and `X-Flujo-Owner-Action: 1`. Answers never contain a key. An agent whose card names
  another address is refused with `code: "a2a_other_address"` and the `address`; send it as
  `confirmedOrigin` when the person agrees. A `PATCH` that moves an agent with a key to
  another site needs the key again.
- `DELETE` moves an agent with its access key and its AIs to the trash and answers its
  `trashId`; `POST /api/trash/{trashId}/restore` brings all of it back for 30 days.
- A saved agent is a model with provider and adapter `a2a`
  (`src/backend/services/model/adapters/a2aAdapter.ts`).
- Code: `src/backend/services/a2a/` (`client.ts` asks and follows a task, `versions.ts` turns
  0.3 into 1.0 and back, `agentCard.ts` reads a card, `chatFiles.ts` decides which files go
  along, `peers.ts` keeps the saved agents, `chatMemory.ts` what an agent already knows,
  `server.ts` answers, `taskStore.ts` keeps the tasks).
