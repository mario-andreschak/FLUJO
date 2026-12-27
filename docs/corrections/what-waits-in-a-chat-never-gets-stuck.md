# What waits in a chat never gets stuck, and Stop never waits for it

Messages that wait are kept in a small file of their chat. Stop, opening the
chat and deleting it once depended on that file: when it was damaged, or while
a big file of a message was read, they failed or waited. And a message given
to an agent with memory before its turn could be neither held by Stop nor
changed, and after a restart it was refused as unknown.

- Stop holds what waits in memory first and saves that afterwards
  (`holdMessages`). It never fails because of the file.
- Do nothing slow inside `inOutboxLane`: whoever opens the chat waits there.
  Read before it, then look again whether the message still waits.
- An answer that ends because the person wrote something new is not stopped by
  them: `stopConversationRun(…, 'new-message')` holds nothing back.
- Stop waits for work that begins only when the agent has the message already
  (`stopStart`). It breaks off everything before that.
- The work of an agent with memory never waits for `inOutboxLane`: whoever takes a
  message back holds the lane until that work has let go of it, and both would wait
  forever. `isStillAsked` reads the file instead.
- One chat that is held up never keeps another one waiting: `startChatDelivery` and
  `goOnAfterRestart` go on with the others.
- Only one outbox scan retries for a workspace at a time. Later sweeps join it
  until storage works again instead of starting more retry loops.
- Whose turn it is decides `nextMessage` alone, also after a restart. Do not
  leave out a chat before asking it.
- A damaged file is set aside once (`readOutbox`). What fails for a moment is
  tried again by itself (`keepAt`), never left until somebody opens the chat. A
  damaged file does not get better by itself: a `DamagedFileError` ends the
  tries, and its copy is made once however often the file is read.
- Stop never says it worked while a question stays open. Where nobody works any
  more it closes the chat itself (`endStandingPersonaRun`).
- Stop returns after the cancellation of an agent with memory is saved. Deleting
  its chat records the deletion and lets file movement wait for the running work;
  neither request waits for work that ignores being stopped.
- Do not hold the right of an agent with memory to work (`commitWhileCurrent`)
  around something that saves its chat: the save takes it too and waits forever.
- An answer is given to the chat as it is when its turn comes (`findMatter` inside
  the lock). The chat loaded before the wait can be an old copy by then: the agent
  would go on without the answer.
- An agent with memory gets a message only when its turn has come
  (`personaChatDelivery.ts`), and the entry goes out of its inbox again when
  the message is held, changed or taken back.
- Stop and Delete answer after `STOPPING_HOLDS_ANSWER_MS`, also when the work
  does not stop. Whoever needs its end waits for `deletionsOver`, as "Undo" does:
  a chat that is back before its work was put aside would count it as failed.
- Start work of an agent with memory with `outsideConversationExecutionLock`:
  the lock is handed on to what is started inside it, and would count as held
  after it is free.

Enforced by:
- `__tests__/chat/cancelRoute.test.ts`
- `__tests__/chat/sendingIsSafe.test.ts`
- `__tests__/chat/sendingToMemoryAgent.test.ts`
- `__tests__/chat/memoryAgentSwitchedOff.test.ts`
- `__tests__/chat/memoryAgentWorksElsewhere.test.ts`
- `__tests__/chat/memoryAgentAsksAndChanges.test.ts`
- `__tests__/chat/memoryAgentGoesOn.test.ts`
- `__tests__/chat/agentsWriteToEachOther.test.ts`

Verified by:
- `__tests__/enduringAgents/personaWorkEnds.test.ts`
