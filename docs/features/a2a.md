# A2A: agents of other programs

A2A (Agent-to-Agent) is an open protocol that lets agents of different programs talk
to each other. FLUJO speaks it both ways: it can ask A2A agents, and other programs
can ask FLUJO's agents. Between two FLUJOs, use [Fleet](./fleet.md) instead: it links
them with a key, keeps the tools of each machine and can open the other one.

## Connect an A2A agent

1. Open the **Fleet & A2A** tab: in the picker of a chat, in a second opinion, or in
   the "Participants" step of a new meeting.
2. Under "Connect an A2A Agent" enter its address, and a bearer token if it needs one.
3. FLUJO reads the agent's card (its name and skills) and saves it. Connecting the same
   address again updates it and keeps its token and the name you gave it.

The token is stored encrypted and sent only to the site whose address you entered, also
while FLUJO looks for the card at the usual addresses there. A card that points to
another site is refused, and redirects are not followed. With an `http` address the token
travels unencrypted, so use `https` for an agent outside your own network.

A connected agent can then:

- **answer a [second opinion](./second-opinions.md) or sit in a meeting**. An agent
  with several skills can be invited once per skill. It keeps one conversation for the
  whole meeting. When it asks a question back, you see the question, together with what
  it wrote before it, and the next round answers it. An agent that answers from a new
  conversation of its own gets the brief and everything said so far again with its next
  turn;
- **lead a chat**. FLUJO adds it to the model list as "<name> (A2A)", so agents can use
  it too. It gets the chat as text and no tools from FLUJO.

In both cases pictures and files are not sent, and the agent is told that they were left
out.

**Check now** reads the card again. While the agent is answering in a chat, the check can
fail after a short wait; the answer goes on, and you can check again when it is there.
**Remove** also removes its model. While that model is answering, or while another model
has it as a fallback, nothing is removed and FLUJO says so. It does not check whether a
flow, chat or meeting still has the agent selected.

A call ends with an answer or with a reason; when the agent gives a reason itself, you see
that one. FLUJO waits while the other side is still working, for up to 30 minutes in a
chat or meeting. When you stop, it asks the other side to cancel the task, which the other
side can refuse. Before the agent has named its task that is not possible: then FLUJO only
ends the connection.

Agents in FLUJO have two tools for this: `a2a_agents` lists or connects agents, and
`a2a_invoke` asks one. It waits 5 minutes, or up to an hour with `timeoutSeconds`.
Work that a linked machine started here cannot use A2A agents.

## Let other programs ask FLUJO

| Address | What it is |
|---|---|
| `/.well-known/agent-card.json` | FLUJO's card: one skill per saved agent, and per model while "Allow direct model calls" is on |
| `/v1/a2a` | The JSON-RPC endpoint; `?agent=<id>` limits it to one agent |

It supports `message/send`, `message/stream`, `tasks/get` and `tasks/cancel`. The same
network, sign-in and workspace-lock settings as for the rest of `/v1` decide who
reaches it.

- The caller picks a skill with its id from the card, in `metadata.skillId`. A name works
  too; an exact id comes first.
- Without a skill, the built-in FLUJO agent answers. If it is not there, the caller has
  to pick a skill.
- A model that is called directly answers without FLUJO's tools.
- The same `contextId` continues the same conversation. Each new message is a new task:
  leave `taskId` out. A message to a task that already exists is refused, but the same
  message sent again (same `taskId` and `messageId`) gets that task back.
- `message/send` answers when the task is done, also with `blocking: false`. A caller that
  closes the connection before that cancels the task.
- A caller cannot approve a tool or answer a Human step. A tool that needs your approval
  does not run, and the task fails and says that it needs a person in FLUJO. When the
  agent runs on a Claude or Codex subscription, the caller may get only a general error,
  or an answer without that tool.
- A task that ends without an answer is reported as failed, never as an empty answer.
- Tasks and conversations belong to the caller that started them: a linked machine, a
  signed-in person, a bearer token, or else this computer. Another caller that guesses an
  id finds nothing.
- A finished task never changes again and is kept for 7 days. A task that was running
  when FLUJO restarted is reported as failed, so nobody waits for it forever.
- A task keeps its newest 200 messages.
- Only text and data parts are read. A message with a file is refused, and there are no
  push notifications.
- A model of another machine is never offered: only the person at this FLUJO uses those.

## For developers

- `GET` and `POST /api/a2a/peers`, `GET`, `PATCH` and `DELETE /api/a2a/peers/[peerId]`
  and `POST /api/a2a/peers/[peerId]/invoke` manage and call the saved agents. Every
  write needs JSON and `X-Flujo-Owner-Action: 1`. Answers never contain a token. A
  `PATCH` that moves an agent with a token to another site needs the token again.
- `/api/a2a/relay/[workspace]/[peerId]/v1` lets a saved agent act as a model. It takes
  only its own token, and only from this computer.
- Code: `src/backend/services/a2a/` (`client.ts` asks, `server.ts` answers,
  `taskStore.ts` keeps the tasks, `peers.ts` the saved agents, `relay.ts` the model).
