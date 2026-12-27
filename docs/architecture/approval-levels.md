# When a person has to say yes: one decision for every AI

What the person sees and chooses: [When the agent asks you](../features/tool-approval.md).
How a run waits for the answer: [Waiting for a person](human-input-waiting.md).

## One question, one answer

`needsApproval()` in `src/backend/services/approvals/needsApproval.ts` decides whether a call has to wait for a person.
Every path asks it, with the same facts: AIs with an API key, Claude, Codex, Antigravity, helpers, AI teams, programs an
AI writes (`run_tool_script`, `call_tool`), agents with memory, automations and calls from another machine. The function
reads no saved state. It gets

- the **level** of the chat: `ask` (before every use of a tool), `matters` (when it matters) or `never`. Whoever is asked
  for a second opinion has `looks`, which nobody chooses: everything that is more than reading and searching asks,
- the **action**: the tool, the id of its app, what kind of app it is, its marks and its arguments,
- the **place**: the folder the chat works in as the disk spells it, where FLUJO keeps its own data, and a way to follow
  links,
- the **permissions** this person gave for this tool in this place,
- **atLeast**: how often this computer asks at least, whatever a chat says.

It answers whether to ask, why (`AskReason`), about what, and what "Always allow here" would allow. The pieces around it:

| File | What it does |
|---|---|
| `askedCall.ts` | Gathers the facts for a real call and turns the answer into what a card shows (`AskedCall`) |
| `toolAction.ts` | What FLUJO knows about a tool: its own one, one of its own apps, or an app of somebody else |
| `chatPlace.ts` | The folder of the chat, links followed also when the end does not exist yet |
| `shellLine.ts`, `commandRules.ts` | Which programs a command line runs, and what each of them does |
| `permissions.ts` | What people allowed for good, and `atLeast` |
| `refusalText.ts` | What the AI reads after a no |

`src/backend/execution/flow/approvalSetting.ts` keeps the level with the chat. Outside programs go on reading and writing
`requireApproval`: yes means `ask`, no means `never`. A level between them is `requireApproval: true` together with
`chosen.level`, so an older FLUJO that opens such a chat asks before everything instead of never.

The card, the settings and the chat page take their sentences from `src/frontend/i18n/catalogs/approvals.ts`: one for
every reason, a type error when one is missing.

A new chat begins with what this person chose last in a chat they began here (`chatSetup/newChat.ts`), otherwise with
`matters`. `never` without a choice is left only for whoever worked in this FLUJO before one could choose, and for the
chats from then. A chat that was brought in from another app and says nothing has `matters`.

What a tool of FLUJO's own app does (looks, changes, starts, sends) stands in `src/shared/flujoTools.ts`, for the rules
and for the card. Each one that may be asked about has a question a person can answer with yes or no, and a few words for
the chat list, in `src/frontend/i18n/catalogs/flujoTools.ts`; the card puts the name of the tool and its arguments under
"Show details". `nameOfThing.ts` turns ids into the names people gave.

## What never asks

Asking the person, looking for tools, reading lists, reading what FLUJO itself keeps of this chat and waiting for a tool
never ask, at no level. A chat that asks before everything would otherwise ask whether it may ask.

## What matters

Work inside the folder of the chat goes on without a question. These ask:

- deleting something FLUJO cannot bring back: the file is larger than all the room there is for earlier states, nobody may
  read it, or the disk is full. The card names the file and says that it is gone for good. This is asked every time,
- deleting or changing something outside the folder, or the folder itself; a chat without a folder has nothing inside,
- changing the computer: installing for everybody, services, users, settings of the system,
- publishing (`git push`, releases, packages), sending data to another computer,
- running a program that has to be fetched first,
- reading passwords and keys, signing in, paying (every time, "always" is not offered); also when a pattern may find them
  (`cat *.env`), when they are copied, packed or linked inside the folder, when another program or a page of the browser
  shows them, or when PowerShell looks through its drive of variables (`cd env:; dir`). Seeing that such a file is there
  (`ls -la .env`) does not ask,
- changing where a push of the repository goes or what git runs by itself (`git remote set-url`, `.git/hooks`),
- typing into a program that already runs, clicking or typing on a web page,
- changing FLUJO itself, starting an agent through FLUJO's own app,
- a tool of an app by its name (deletes, sends, pays, invites), by its mark ("destructive"), or because the app does not
  say that the tool only reads,
- a command nobody can judge.

Everything else that is deleted or overwritten comes back with one click
([earlier files](earlier-files.md)), so it does not ask. `ChatPlace.goneForGood` tells the two apart: it asks the same
store that keeps the files. "Don't ask" asks about none of it, but the files are kept there too.

The last one is the rule the others rest on: **what FLUJO does not know, it asks about.** A program that is not listed,
a `$(…)` in a place that matters, a path only the running program knows: all ask.

## Reading a command line

`shellLine.ts` splits a line the way bash, PowerShell or cmd would, into every program it runs: behind `;`, `&&`, `|`, a
line break, in `$(…)`, backticks, `<(…)`, in `sh -c "…"`, `cmd /c`, `powershell -Command`, `-EncodedCommand`, `xargs`,
`find -exec`, `env`, `sudo` and the like. When the shell is not known, the line has to be harmless in each it may be: on
Windows the app chooses PowerShell or Git Bash by the line, elsewhere `/bin/sh` is bash on one computer and dash on the
next. A grammar this reader does not follow is "unclear" and asks.

`EffectReader` follows the line from folder to folder. A `cd` may have failed, a block (`{ … }`, `if`, brackets in
PowerShell) may have been left out, and a loop whose turn ends in another folder than it began runs its next turn there:
each command is judged in every folder it may run in, and in an unknown one when they cannot be counted. A variable is
followed only when it is the word of a loop and nothing else in the line changes it.

Paths and folders are read as FLUJO's own apps read them: spaces and line breaks around them do not count.

Existing readers were looked at first: `shell-quote` splits words only and drops what it does not know, `tree-sitter-bash`
and `mvdan-sh` are exact for bash but bring a large binary and know neither PowerShell nor cmd. None says what a program
does, which is most of the work. The own reader may be simpler than theirs because it may give up: giving up asks.

Nobody finds by reading what such a reader misses, so `__tests__/approvals/realShell.test.ts` lets the shells of the
computer say it: random lines that FLUJO lets run without a question are run by `/bin/sh` and bash, with stand-ins for
the programs, and may do no harm. After a change of the reader look longer: `SHELL_LINES=50000 SHELL_SEED=2`. For
PowerShell there is no such test; compare with its own `Parser.ParseInput`, which only takes a line apart.

Paths are followed to where they really lead, step by step (`link/../x` lies beside what the link leads to), before they
are compared with the folder. A name behind a wildcard folder (`packages/*/dist`, `for d in packages/*`) may be a link
that leads anywhere, so FLUJO looks up which folders the pattern finds and follows each of them: only one that leads out
of the folder, or a pattern FLUJO cannot read as every shell does (`**`, `.*`, `*/..`), asks. Looking at `\\server\share` alone signs in to the other computer, so such a path is never
followed, only judged by its name.

## "Always allow here"

A permission holds the person, the place, the app's id, the tool, the kind of action and, for a command, the program with
its subcommand, for a file outside the chat a path. The place is the folder of the chat, or the chat itself when it has
none. Names are never the key: two apps, agents or folders may have the same name.

- `git push` is allowed for the place it goes to (`git push` for the usual one, `git push backup`), only from the folder
  the chat works in, and never with `--force`, `--mirror`, `--delete` or `:branch`: those ask each time.
- A command whose options say where it acts is not offered (`fly deploy --app other`, `kubectl delete pod -n prod`,
  `pip install --target=…`), nor one that runs whatever stands behind it (`docker run`, `kubectl exec`): the same two
  words would allow something else the next time.
- Deleting is allowed for the one thing that was deleted and what is in it, changing for the folder the file lies in.
  A whole disk, the home folder and a folder that holds the chat's own are never offered.
- It also keeps what the tool was (`definition`: description, arguments and marks). When the app changes it, the next
  call asks again and says why.
- It is saved before the AI goes on, so the next call of the same kind does not ask.
- What is allowed comes from the question FLUJO saved, never from the request that answers it.
- When the file that holds them is damaged, nothing is allowed for good and FLUJO asks when it matters. The file is written
  anew at once, and the damaged one is kept beside it. While it is only locked, FLUJO asks and what it holds stays.
- A permission for a chat ends with the chat. All of them stand in Settings → Privacy and access, and those that count in
  one chat in its details (`GET /api/permissions`, `?chat=`).

An earlier FLUJO had "always allow" too, by the name of a tool, in several places and for the self-running programs only;
it was removed in #438. This one is part of the one decision, holds ids and can be read and taken back.

## Nobody gets around it

- **A helper** asks at the level of its chat, in that chat. It can start with nothing freer.
- **A second opinion** has `looks`, or `ask` where its chat has that, and its questions stand in that chat. Those in a
  meeting have the level of the meeting (`levelOfMeeting.ts`).
- **A request** (`metadata.requireApproval`, `metadata.approvalLevel`) of a program outside this computer can make a chat
  ask more, not less. Changing the choice itself (`PATCH /v1/chat/conversations/{id}`, `PATCH …/setup`) is the person's
  click, and FLUJO cannot tell a click from another caller it accepts there: a program that may change chats may also
  choose less. The machine a fleet chat belongs to chooses the level of that chat, whatever its link allows it here.
- **Another machine** decides with its own `atLeast` on top of what the asking chat wants, and a step of an agent can say
  that certain tools always ask (`requireApprovalFor`, `requireApprovalForWrites`), at every level.
- **`atLeast`** is asked first and no permission takes it away. Only an admin of the computer can change it. The card
  says when it is this computer that asks and not the chat.
- **A run that is not saved** has no chat that could show the question, so it ends with `approval_required`. Where this
  computer asks in every chat, agents that other programs start as tools (`/mcp`, `execute_flow`) are saved and wait.
- **What an AI sends instead of arguments** (`null`, `false`, nothing) counts as no arguments; the call still asks.

## What it is not

A question is not a lock. A script that lies in the folder of the chat may run without a question, and it can do whatever
the person can do. The marks of an app are what the app says about itself. Whoever wants a wall needs a machine or a
user account of its own for the work.

## Tests

- `__tests__/approvals/needsApproval.test.ts`: the table of commands, files and app tools, with the hostile ones.
- `__tests__/approvals/realShell.test.ts`: random lines, run by the shells of this computer (not on Windows).
- `__tests__/approvals/askedCall.test.ts`: links on a real disk, changed tools after "always", people, chats, `atLeast`,
  a damaged file.
- `__tests__/approvals/levels.test.ts`: what today's settings mean, and that no request makes a chat ask less.
- `__tests__/flow/waitingForPerson.test.ts`: every level with an AI with an API key, Codex, Claude and Antigravity, also
  after a restart.
- `npm run journey:tool-approval`: the same in a browser.
