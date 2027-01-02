# Work goes on by itself

A run that began goes on until it ends, needs a person or is stopped. FLUJO can be
closed, crash, or lose its power, the computer can sleep, the network can be gone, and
the plan of an AI can be used up. None of them ends the run. How a run waits for a
person is described in [human-input-waiting.md](human-input-waiting.md).

| What happened | What the run does | What the person sees |
| --- | --- | --- |
| FLUJO was closed, killed or crashed | Goes on after the next start | One line in the talk: "FLUJO was closed while this chat worked. It goes on from here." |
| … three times within an hour, and the chat got no further in between | Does not go on by itself (see [A chat that ends FLUJO](#a-chat-that-ends-flujo)) | "FLUJO ended three times while this chat worked on the same step, so it does not go on by itself", with "Try again" |
| FLUJO stands still: its page answers nobody | Goes on, after the launcher ended FLUJO and started it again (see [A FLUJO that stands still](#a-flujo-that-stands-still)) | The same line in the talk. The terminal says "FLUJO did not react for three minutes, so it was ended." |
| … and one of its apps was deleted meanwhile | Brings the app back from the trash until the run ends (`appsOfRun.ts`) | Nothing. When the app is gone for good: "Works without <app>: this app is not here." |
| … while a tool ran that may have changed something here | Goes on. The AI is told that nobody knows whether the call finished, what it showed last and which files have changed, and looks before it does it again. | The same line in the talk |
| … while a tool ran that sends, pays, publishes or changes a service, in a chat that asks | Waits. The call is never made again by itself. | "Needs you": the call, since when it ran, what it showed last and which files have changed since its step began, with "It happened, go on", "Do it again" and "Stop". One answer can count for all chats that ask this. |
| The plan of its AI is used up | Is saved as paused and goes on when the plan is full again, also days later and after a restart | "The chat goes on by itself at 14:05.", with "Use another AI" and "Stop" |
| Its AI does not answer: overloaded, starting, no network, machine away | Its step asks again, with growing pauses of at most five minutes, for as long as it takes | "The AI does not answer. FLUJO tries again at 14:05.", with "Use another AI" |
| Its AI says no for good: there is no such AI, the key is wrong, the account may not use it, or the AI asks itself | Ends with the reason (`retryAfter.ts`, `ownRequests.ts`) | "There is no such AI at this address", with what helps |
| The computer slept | Goes on where it was | Nothing |

"Go on with work after a restart" in the settings (`goOnAfterRestart`) is on. Turned
off, a run that was cut off says that it stopped. A chat that waited for a person or for
the plan of its AI still goes on once that is over.

A run gets another number each time it goes on, and a page that was open all the time still
names the one before. So Stop counts for every number the work has had (`goesOnFrom` in
`chatWork.ts`), also when it was pressed while FLUJO was away. Work that was asked for after
that one had ended goes on.

## What is written down

- **Each step.** A checkpoint before and after each step says where the run stands and
  which way it takes next (`recoveryCheckpoint.ts`).
- **Each tool call.** The call is on disk before it runs, and its result as soon as it is
  there, also while other tools of the same round still run (`runToolRound.ts`). Every AI
  works that way, whether FLUJO or its own program calls the tools
  (`liveModelProjection.ts`). The first call that may change something saves the whole
  chat, with the tools the step offers. What follows goes into the log only.
- **What a call can do.** `readOnlyHint` and `idempotentHint` of the tool tell whether it
  may simply run again. `ownToolEffects.ts` says it for the tools of FLUJO itself. A tool
  that says nothing about itself counts as one that changes something.
- **Who works on it.** `recovery.owner` names the process (`runOwner.ts`): its number, and
  a mark that no later process with the same number has. The same mark says who holds the
  lease of an agent with memory. It stands in a file of its own (`persona-lease-holders`),
  because FLUJO 3.51.4 refuses a lease with a field it does not know (`leaseEnd.ts`).
- **What is known of a call.** While a call goes on that may not be repeated, the end of its
  output goes into the log every five seconds (`callOutput.ts`), and how the files were before
  it is kept ([earlier files](earlier-files.md)). When the call is cut off, both tell the AI or
  the person more: the last output, and the files that are different now (`changedBy` in
  `cutOffCalls.ts`). How a program ended that FLUJO did not hear of is not known.

`recoveryRecord.ts` holds the one rule how the record follows from these events. The run
uses it while it works, and a chat that is loaded uses it on the log lines that came after
its last save, so both end at the same record.

## After a start

`goOnAfterRestart` (`src/backend/services/pendingInputs/goOnAfterRestart.ts`) looks at the
chats after the start and then once a minute, because another FLUJO that uses the same
data can end at any time. It takes the one that has waited longest first. Runs get their
places from the same line as every other run, so as many go on at a time as the computer
takes. A chat whose look takes long holds up only the look it is in: the next one, a minute
later, leaves that chat alone and goes on with the others.

1. A run belongs to the process that owns it. While that process lives, nobody else
   touches the run. When it is gone, one FLUJO takes the run over under a lock of the data
   folder and puts its own mark on it (`takeOverInterruptedRun` in `interruptedRun.ts`), so
   two FLUJO that start together never both go on. A chat and the helpers it waits for
   go on in one FLUJO: a helper is taken over only from its chat, never alone. If they were
   apart, the chat would ask another helper, which does the same work again.
2. What had ended stays as it is. The run goes on behind the last finished step.
3. A call that had begun and has no result is made again when it only reads or may be
   repeated: the AI is told that the call has no result and calls again if it still needs
   it. Of every other one nobody knows whether it finished (`cutOffCalls.ts`). The AI hears
   exactly that as the result of the call: look first, also whether what it started still runs (a command
   whose app was killed with FLUJO does), do only what is missing, and never
   repeat what you cannot check and what would reach somebody else. The person is asked only
   where a second time could hurt somebody outside: the call sends, pays, publishes, clicks on
   a page or uses a tool of an app that does not say it only reads or stays on this computer
   (`reachesOthers` in `needsApproval.ts`, the same reading of a call that approvals use). A
   chat that never asks is not asked here either, unless this computer asks in every chat.
   An approval that was given before is used up.
   FLUJO can be killed again before that question is saved, so the call counts as begun
   until then (`foldRecoveryEvent` in `recoveryRecord.ts`).
4. The helpers of a run are taken over with it. Each goes on where it stood, and what a
   helper has to ask stands in the chat that waits for it too, and what it has an answer to
   no longer does, also when FLUJO was killed between the two saves. A helper its chat knows
   nothing of was lost with the last save of that chat. It ends as stopped, also when it asked something, because the
   chat asks for a helper again.
5. A Static step notes at which entry it stands (`staticHold`), so its calls follow the
   same rules. A call that was cut off counts there as one that did not work. The step goes on
   with "nobody knows" as the result, which the AI after it reads, or ends when it shall end then.

**Two FLUJO that use the same data** see what the other one saved. A copy in memory
remembers the time and size of its file. When the file is another one, the chat is read
again (`forgetOutdatedCopy` in `conversationStateCache.ts`): when the list looks at the
files, when somebody opens the chat, and before a run, a delivery, a change or an answer.
A chat that works or waits for a person here is only given up when a run of the other
FLUJO went on with it. An answer is given in the FLUJO where it was clicked. When a
run of that chat has not come to its rest in the other one, or that one holds the work of the
agent with memory, the answer waits until it is free (`whenWorkIsFree` in
`answerPendingInput.ts`): saved earlier, it would be written over there. It also waits while
a FLUJO takes over the chat of a helper that asks already (`chatStillTakenOver`), and then
looks at both chats once more, as they are saved by then. A run there that waits
with an open line for the answer does not rest, so in the end the person reads that they can
answer there, and the question stays. An answer to a helper
brings its chat here too. The chat is saved before the helper (`saveAnswered`), so the other
FLUJO never sees an answered helper without seeing who goes on with it.

What waits in a chat stands in one file for both, and every change of it is made on what the
file says at that moment (`changeSavedOutbox`). The messages go out through the FLUJO that
holds them; when that one is gone, the other one takes them over.

The two have to run on the same computer, or in the same container. Whether a FLUJO still lives
is asked of the operating system, and that knows only its own processes. Two containers or two
computers with one data folder are not supported: each takes the other one for gone and goes on
with its work.

The AI of a program such as Codex, Claude or Antigravity ends with FLUJO. The chat goes on
with the session that program kept, where it offers one, and otherwise with the talk as
FLUJO has it.

Closing FLUJO is treated like a crash (`src/backend/closing.ts`): from then on no chat is
saved any more, because what a tool answers whose program was just ended is no result.

An **agent with memory** works through its dispatcher. Its chat goes on there, with the
rights of that work: `reconcilePersonaLease` frees the lease of a process that is gone at
once, and work that had not begun goes back into the queue. A lease that is at work in
this process is not taken away after a sleep of the computer (`leaseEnd.ts`). The upkeep
of a memory is no work of the person: when its AI takes nothing more it ends, so that the
agent is free, and is begun again later.

An **automation** sees one run from its start to its end, whatever interrupts it
(`src/backend/services/scheduler/whenAtRest.ts`). Its next start waits as set for runs that overlap.

A **result for another chat**, of a helper in the background or an agent that was run as
a tool, is promised in the chat that works on it (`resultFor`). It is brought once when that
chat ends, however much later (`bringResult.ts`).

A chat that comes **from a backup or a copy** rests (`bringToRest`). It was put aside
at some moment, and what it did then can be long over or done by the chat it was copied from.
It works again when the person says so, and brings no result to anybody by itself. What it asks
the person stays.

A chat that comes **out of the trash** is as it stood when it was deleted. It is saved with the words
its AI was just writing before its work is stopped (`keepForUndo`), and marked as nobody's work when it
is back (`goesOnFromTrash`). So "Undo" brings back those words and what was asked, and the work goes on
at once, however long the chat lay there and however often it was deleted. The talk says "This chat was
deleted while it worked. It goes on from here." The work of an agent with memory is put aside with its chat
(`putPersonaFlowDispatchAside`), and it is cancelled when the chat goes for good. When the agent itself
is deleted, its work ends first and its chats keep every word (`endWork` in `personaTrash.ts`).

A **paused chat that cannot go on** when its time has come, for example because its agent with
memory is turned off, keeps the computer awake for two minutes more and then no longer
(`stayAwake/atWork.ts`). It still goes on as soon as it can.

**The version before**, 3.51.4, reads all of this. It offers a call that was cut off for an
ordinary approval, so its checkpoint says `tool:unknown` (`markCallsCutOff`), and 3.51.4 does not
make such a call again. It shows a paused chat as waiting for an approval, with nothing to answer, and the
pause goes on when the newer version runs again.

## A chat that ends FLUJO

A chat itself can be what ends FLUJO: it takes all memory, or FLUJO hangs in it. Going on after every start would
then end FLUJO for ever, and the AI would be paid again each time. So whoever takes a run over writes down in its record
when FLUJO ended and how far the run had come (`cutOffs` in `RecoveryRecord`). The third time within an hour at the same
place, the run ends as one that may not go on by itself (`isCutOffAgainAndAgain` in `interruptedRun.ts`).

- **Further** is a finished step, a result of a tool, or a message of somebody. What the AI says before its step is done and
  a call that was cut off are none: both come again each time.
- **Only work counts.** A run that waited for a free place, for a person, for the plan of its AI or for its helper is
  not what ended FLUJO. The helper that worked rests, and the chat that waits for it goes on and hears why.
- Messages that wait in such a chat stay there, as after an error.
- When the person lets it go on, the counting begins anew.
- FLUJO does not ask whether it crashed or was closed. Somebody who closes it three times within an hour while an AI thinks
  about one step finds the chat at rest and lets it go on.

## A FLUJO that stands still

FLUJO does its work on one thread. When that is stuck, nothing in FLUJO can notice or say so, but its launcher is a program of
its own. From the end of its start on, FLUJO tells it every ten seconds that it is alive (`sayAlive` in
`src/backend/launcher.ts`). When the launcher hears nothing for three minutes, it kills FLUJO, and what
FLUJO started ends as after a crash (`bin/server-watch.mjs`, `bin/server-stop.mjs`). Then FLUJO starts again: from a terminal and in
Docker by its launcher, in the desktop app like after a crash, so the app stops trying when that happens again and again.

A FLUJO that works is never ended:

- Nothing counts before the first sign. A start that converts much data takes as long as it takes, and an older FLUJO that
  gives no signs is left alone.
- The launcher counts its own looks, one every ten seconds, and not the clock. While the computer sleeps, or is so busy that the
  launcher gets no time either, there are none.
- With an open debugger nothing counts.
- Once somebody closes FLUJO, the 25 seconds for closing count instead. When it stands still while it only waits for something to
  be saved before it closes, it is closed and not started again.

One thing that held FLUJO up was its terminal. Windows holds up whoever prints to a window in which somebody marks text, and a single
click is enough for that. Ctrl+S does the same in every terminal. So what FLUJO says there is printed by a thread of its own
(`bin/terminal-output.mjs`): the lines wait, and the work goes on.

Others do it in the same way, and this is what FLUJO took from them:

- [native-watchdog](https://www.npmjs.com/package/native-watchdog): whoever watches is not on the thread that can be stuck.
- [VS Code](https://github.com/microsoft/vscode/blob/main/src/vs/platform/terminal/common/terminal.ts), which watches the process of
  its terminals: a computer that wakes up gives no false alarm.
- [systemd](https://man7.org/linux/man-pages/man3/sd_watchdog_enabled.3.html): the time is a multiple of the pause between two
  signs, so one that comes late does no harm.
- [Kubernetes](https://kubernetes.io/docs/concepts/workloads/pods/probes/): a start is not watched, and a busy
  program must not be taken for a stuck one, so three minutes and not seconds.

## An AI that takes no work

`waitForAi.ts` runs after each step that failed. `whenToAskAgain.ts` decides when the AI is
asked again: at the time it named, otherwise after a pause that grows to five minutes. No
number of tries ends it. An error that only the person can change (a wrong key, no money,
a request the AI does not take) ends the run as before.

A used-up plan, or a limit that lasts longer than five minutes, is a **pause**: the run
lets go of its place and its memory, and the chat is saved with the time (`resumesAt`). A pause is one of the things a chat waits
for (`pendingInputs`), like a question that nobody has to answer. The look that comes every
minute goes on with it. A paused chat stands with those that work, and the computer stays
awake for it when it goes on within a day. A new message or another agent ends the pause at
once.

Nothing is asked again while a call of the step has no result: the AI could do a second
time what is done. An answer that broke off is continued.

A list of AIs tries its next one first, and waits only when none of them takes work.

Chats with a goal use the same pause.

## No clock ends a run

There is no longest time for a run. What can hang has a watch of its own that asks or
starts only that part again: a tool its time limit, an app its reconnect, a program of an
AI its check that it still works.

## What is not covered

- A FLUJO that works for another one (worker mode) and a run an outside app leads with its
  own tools do not go on by themselves. The one that asked does that.
- A meeting picks up its round from its own record: whoever has not answered yet is asked.
  It looks at the setting. It waits, and the person presses Go on, when a call that was cut
  off may have changed something, when an agent of several steps had already done
  something in this round, or when an agent with memory had not answered yet.
- A workflow beside a chat and an AI team pick up their own work after a start, from their
  own record. They do not look at the setting.
- An answer of a meeting's seat that waited for `fleet_ask` is not taken up by itself after a
  restart. The person presses Go on.
- Other work of an agent with memory than a chat (a task, a plan, a meeting) that had
  begun ends with an error when its FLUJO is gone. A task is tried again by its own rule.
- A chat that is never saved, because an outside app asked for that, ends with FLUJO.
- FLUJO can be killed in the moment between a Signal step and the line that says it is done.
  The signal is sent again then.

## Tests

- `__tests__/flow/goesOnByItselfProcess.test.ts` starts FLUJO as a real process and kills
  it at random moments of runs with reading and writing tools, half of the time right after a
  tool did something, with one process and with two on the same data. A server beside it counts what the writing tools did.
  One chat asks its person, the others never ask and their AI looks for itself.
  `GOES_ON_KILLS=200` sets how often.
- `__tests__/flow/loadInterruptedChats.test.ts`: where a chat goes on whose log says more
  than its file, and what a FLUJO does with a copy that another one made outdated.
- `__tests__/flow/whatACutOffCallDid.test.ts`: what the person is shown of a call that was cut off.
- `__tests__/chat/twoFlujoOneChat.test.ts` and `__tests__/chat/memoryAgentGivesPlaceAfterRestart.test.ts`:
  who delivers and who answers a message.
- `__tests__/chat/restsWhenItEndsFlujo.test.ts`: a chat that ends FLUJO again and again, and its helpers, agents with
  memory and automations.
- `scripts/server-watch.test.mjs`, `scripts/bootstrap-launcher.test.mjs` and, with a built FLUJO and a chat at work,
  `scripts/ending-acceptance.mjs`: a FLUJO that stands still is there again, and a sleeping computer, a slow start and a
  debugger are no reason to end it.
- `scripts/terminal-output.test.mjs`: a terminal that holds up what FLUJO says does not hold up FLUJO, and has all of it afterwards.
- `__tests__/enduringAgents/readByTheVersionBefore.test.ts`: 3.51.4 reads what is written here.
- `__tests__/flow/waitingForPerson.test.ts`: what each kind of call gets after a restart,
  a pause and its end, helpers, other AIs, Stop, and a kill after every single write.
- `__tests__/chat/memoryAgentGoesOn.test.ts`: the same for agents with memory.
- `__tests__/chat/stopAfterRestart.test.ts`: Stop while FLUJO is away, and on a page that shows the work as it was
  before, for chats, agents with memory and meetings.
- `__tests__/chat/linkedMachineAway.test.ts`: a step on a linked machine and `fleet_ask` when the
  line breaks, and after a restart on either side. `scripts/fleet-line-out.mjs` does it with two
  real FLUJOs.
- `__tests__/flow/whenToAskAgain.test.ts` and `__tests__/model/busyProviderComeBack.test.ts`:
  when an AI is asked again.
