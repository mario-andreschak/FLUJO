# Ultrateam: a team of agents in your chat

Some jobs are too big for one agent: a guide with several chapters, a website with
many pages, research on several questions. Type `/ultrateam` and the job in a chat,
and the chat's agent sets up a team to do it:

- **a lead**, who splits the job into pieces, hands each builder one, and puts the
  pieces together at the end;
- **builders**, who each do one piece;
- **one reviewer**, who checks every piece and the whole. Work only counts once the
  reviewer accepts it. Anything sent back goes to its builder again.

The team works on a FACTORY job board in your workspace. FACTORY is FLUJO's engine
for teams of agents; you need nothing extra for it.

## Start a team

1. Open a chat, with an agent or with an AI.
2. Choose **AI team** under **+**, or type `/ultrateam`, and write the job, for example:
   `/ultrateam Write a short guide for new bakers in three parts.`
3. The agent proposes the team: a name, a role and instructions for each member.
   It may give a member another AI or fewer apps. A member never gets apps the
   chat's agent does not have.

When a step's **Many helpers at once** setting is **Whenever it helps** (`ultracode: "always"` in FlowSpec), the agent may also decide on its own
that a job needs a team.

## Watch it work

A line above the message box says that the team works. It opens the **Progress** of
the chat, with a **team card**:

- each member with its role and what it is doing: *working*, *waiting* (it uses
  no AI while it waits), *done* or *stopped*, with how many turns it took;
- the board's tasks in four columns: *To do*, *Doing*, *In review* and *Accepted*,
  with each task's checklist ("2 of 3 done") and how many times it was handed in;
- the team's messages: members ask each other and you questions, report progress
  and blockers, and point at someone with `@name`.

**Pause** and **Stop** hold the whole team, **Go on** takes it up again where it was, also
after **Stop**. Right after a stop you can also press **Undo**. You can stop one member, too.
What was handed in stays readable: open a task on the board, and you see the words of the
member and the text of each file, also when the team was stopped.

In the list of chats the chat stands under *Working* as long as its team works, with how
many of the tasks are done.

Each member is a real chat of its own. You find them below your chat in the list,
named after the member (for example "ana").

The page **Machines** lists every team under **Teams at work**, live, wherever it
works, with its board and a link back to its chat. FACTORY's own teams on rented
machines stand in the same list (see [FACTORY teams](../engineering/contracts/factory-wave-observatory.md)).

## Tests

The lead can give a task its own tests: a command that must pass, for example
`node --test slugify.test.mjs`. You do nothing for this:

1. The builder hands in its files, the tests too.
2. The reviewer accepts them.
3. FLUJO runs the tests on a fresh copy of exactly the handed-in files.
4. When they pass, the task is accepted. When one fails or takes too long, the task
   goes back to its builder, who gets the output. FLUJO also ends whatever the test
   started, for example a server.

Tests of different tasks run beside each other, so none waits for another one.

The **Board** tab shows where a task's tests stand: *Tests are waiting*, *running*,
*passed* or *failed*.

## Change the tasks yourself

Until the lead hands in the whole job, you can change what the team does on the **Board**,
also while it is paused:

- **Add task** asks what should be done and which builder does it.
- The **…** at a task, and its details, offer
  - **Change the text**: what should be done, and what counts as done;
  - **Give to…**: another builder or the lead, each shown with the AI it runs on, or
    nobody for now;
  - **Take back**: it is no longer to be done. **Taken back** below the board lists such
    tasks, and **Bring back** makes them count again.

  Each offers **Undo**.
- **Tell the lead about this** in a task's details writes to the lead, who sees which task
  you mean.

The team hears of a change at once. A member that works on the task stops and goes on in the
same conversation with what the board says now; an outside member (Claude Code or Codex) is
started again for that. Work on the old text never counts for the new one, also when it was
handed in already, and its tests stop. **Undo** brings the old text back, and what was
handed in for it counts again, with its review: nobody does the same work twice. Work that
waits for the reviewer when its task gets another owner is still reviewed.

A task that is done stays as it is: a new text for it becomes a new task. Of the whole job
you can change the text, which is also the team's goal, until the reviewer has accepted it.
The details of a task show its text and its tests as they are now, and of a changed task also **Changes**: what was changed and when, whether you, the
AI in the chat, another machine or a member of the team did it, and the earlier text or
tests.

All of this also works for a team on another machine. If the FLUJO there is too old for it,
FLUJO says so.

Tests are commands an AI chose, and they run with FLUJO's rights on your computer.
So FLUJO asks you in the team's chat first (*Tests need your OK in the chat*) when

- the chat asks first ("When it asks you"), or
- the chat's agent cannot run commands itself, or its step asks before it runs one, or
- the lead marked the test as one for publishing, a release or a live system.

If you say no, the task waits and the lead hears why. FLUJO asks again when you
press **Pause** and then **Go on**.

A test can only start when its program is on your computer. Tests start without a
shell, so `npm test` does not work on Windows; the lead is told to write `node --test …`
instead. If a program is missing later, the lead gives the task another test, or takes it
back and gives it out anew; what was handed in and its review stay. You hear of it only
when the work cannot be checked without that program: then the lead tells you which one to
install, and FLUJO runs the test by itself once it is there.

Tests go on after FLUJO restarts. A run that ends without a result (FLUJO was closed,
the computer went to sleep) is started again by itself.

## What the members can work with

Members use the apps of the chat's agent, or fewer. A team that is started without a
chat (from another machine or through the API) gets a chat with the tools of the
built-in FLUJO agent: a shell, files, a browser and FLUJO itself. Members that run on
another machine work with the job board only; FLUJO runs their tests on the machine
the team belongs to.

Members can write each other messages of any length. A long one arrives whole; its reader
gets it in parts.

## How it ends

When the reviewer has accepted the whole job, the lead's answer comes back into the
chat, and the chat's agent writes the final answer for you. Members hand their files in on the
board; when you wanted files and the chat has a folder, the chat's agent writes them there, where
you can look at each change and take it back. Questions a member sends
to you arrive in the chat the same way; the agent answers them for the team.

If you press **Stop** in the chat, the team pauses instead of spending more; press
**Go on** at its card, or ask the chat to go on with the team. Deleting the chat also pauses its
team. Bring the chat back within 30 days and the team goes on where it was. If the chat is removed
for good, its team and board are removed with it. A team keeps going after FLUJO restarts.

## A team for a meeting

A [meeting or a second opinion](./second-opinions.md#a-team-that-works-for-a-meeting)
can have a team too. It reports to the meeting instead of a chat, and pauses when the
meeting is stopped.

## Outside members (off by default)

A builder or the reviewer can also be a **Claude Code** or **Codex** worker running
on this computer. These outside members get full access to the computer, with no
questions asked, so they are switched off until you allow them in **Settings →
Running and limits → Helpers from outside** ("Let teams use Claude Code or Codex as members"), with the
folder they may work in (`PUT /api/ultrateam/settings` does the same).
The agent then names the program and the folder for that member.

## For developers

- The chat's agent gets the tools `team_start`, `team_status`, `team_message`,
  `team_member`, `team_task` (change a task's text or owner, or take it back), `team_stop` and `team_go_on`; members get FACTORY's own board tools, bound to their name
  (`factory_workflow`, `factory_submit_workspace`, `factory_review`,
  `factory_message`, `factory_inbox`, `factory_task_progress` and others).
- `GET /api/ultrateam?conversationId=<id>` returns a chat's teams as the card shows
  them; `PATCH /api/ultrateam/<teamId>` with `{"action": "pause" | "resume" | "stop"}`
  or `{"action": "stop-member", "member": "<name>"}` changes one. `resume` also takes up a stopped team. `GET /api/ultrateam/<teamId>?changesOf=<taskId>` adds what was changed about one task and what was handed in for it: short files with their text; `&file=<path>` gives one file whole.
- **Add task** on the Board is `{"action": "add-task", "name": "<builder>", "text": "<what to do>", "operationId": "<UUID>"}`:
  a part of the team's job, given out by the board's supervisor, checked by the
  reviewer, and told to the lead. Retrying the same `operationId` returns the
  first addition instead of making the task twice. It works until the lead hands in the whole job.
  A paused team takes it and starts it when it resumes. **Tell the lead about this**
  on a task is `{"action": "message", "text": "<message>", "taskId": "<task>"}`.
- Changing a task is `{"action": "change-task", "taskId": "<task>"}` with any of `text`,
  `acceptance`, `name` (`null` for nobody) and `takenBack` (`true` or `false`). `taskChanges.ts`
  hands it to FACTORY's `factory_change_task`, which the lead can use too; FACTORY keeps every
  earlier text and test (`factory_workflow {"action": "history"}`) and writes to the members. A hand-in
  belongs to the text it was made for, so Undo sends the earlier text exactly as it was. Its event
  `task_changed` says whose work ended (`ended`), and `teamRunner.ts` ends that member's turn,
  unless the member made the change itself. An outside member's worker is stopped and started
  again. `teamGates.ts` ends the question and the run of a hand-in or a test that no longer counts.
- The answer to `change-task` is `{ team, task }`: `task` is the id of the changed task, or of
  the new one made from a task that was done.
- `GET /api/ultrateam/[teamId]?changesOf=<task>` adds `changes` to that task: every change with
  the text (`before`) or the tests (`testsBefore`) before it, and `countsAgain` when earlier work counts again. The page asks for it when the person opens **Changes**, so the regular
  reads stay small. FACTORY knows who changed a task only for members; the team's record keeps
  whether it was the person, the chat or a linked machine (`taskChangeMakers`).
- Tests are FACTORY gates. `teamGates.ts` runs them as the board's supervisor, one at a
  time per task, for every task in `verification`. The lead must write a `timeoutMs` and
  a program that starts without a shell; otherwise the task, or the change of its tests, is
  refused with what to write instead. The lead changes them with `factory_change_task {"gates": [...]}`. A task handed in as a Git commit goes back to its builder, who is told to hand
  in files.
- FACTORY ends a test and everything it started at the time limit. On Windows it leaves alone
  what a test that ended by itself left running; `testPrograms.ts` ends that. A run from
  before a restart that still counts as going well after its limit is started again: its
  process number may belong to another program by then.
- The board lives in the workspace's data folder under `ultrateam/<teamId>/`.
- `npm run journey:team` checks it end to end with free local stand-in AIs.
