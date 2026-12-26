# Files an AI changed can always come back

What the person sees: "Details" → "Files" lists every file a chat changed, each with "Undo"; "Go back to here" brings
the files back together with the talk; "Settings" → "Storage and backup" → "Changed without a chat" lists what other programs changed with the apps of FLUJO.
How a deletion that cannot be taken back asks first: [approval levels](approval-levels.md).

The rule: **what FLUJO can bring back needs no question, and what it cannot bring back asks first.** The sentence on the
page and the behaviour are the same thing.

## One place

Every tool of an app runs through `callTool` (`src/backend/services/mcp/tools.ts`), whoever asked for it: an AI with a
key, Claude, Codex, Antigravity, a helper, an automation, an agent with memory, a meeting, a linked machine, or a program
outside FLUJO that uses FLUJO's apps. `callTool` calls `keepFilesOfCall` (`src/backend/services/earlierFiles/filesOfCall.ts`)
before the call and settles it afterwards. Nothing beside a caller has to remember it, and a test fails when another file
asks an app for a tool.

`keepFilesOfCall` never stops a call. When something goes wrong while keeping, the call runs and the log says so.

| File | What it does |
|---|---|
| `filesOfCall.ts` | What a call can change, from the same reading of tools and commands the question to the person uses (`filesTouchedBy`); tells the chat afterwards |
| `earlierFilesWorker.ts` | The questions to the worker thread, one thread for each workspace |
| `earlierFilesWorkerSource.ts` | The thread: keeps, compares, lists, brings back, clears away |
| `changedFiles.ts` | The lists the pages show and the way back |
| `room.ts` | How much of the disk it may take |
| `oldFileStates.ts` | Takes over what FLUJO 3.51 and older kept in git repositories |

It needs no git and works in every folder. Everything lies in `snapshots/` of the workspace: `files.sqlite`, and files
larger than 256 KB beside it in `contents/`.

## Before and after a call

- **A file the call names** is kept as it is, before the call runs, wherever it lies: what `write_file` overwrites, what
  `rm`, `mv` or `sed -i` in a command names, what an app of somebody else says in its arguments. A file that is about to be
  deleted gets a second name in the store when that is possible, so even a film costs nothing.
- **A command or an app of somebody else** can change more than it names. The thread compares the folder of the chat, and
  every folder the command goes to, before and after. It knows each file by its size and times and keeps contents while
  there is time. The first look at a large folder runs while the AI still thinks (`lookAtChatFolder`), and a call waits for
  it no longer than two seconds. After that the system says what changed (`fs.watch`), so later looks are short.
- **What nobody can know is said.** After a command FLUJO says "Commands may have changed other files too", and never
  "No file was changed". `isElsewhere` marks these calls: a command whose effect cannot be read, a folder that was not
  compared in time, an app that does not say what it did.
- **A program that goes on** (`_meta.flujo.running`) is looked after until it ends. Looking takes no more than one part in
  twenty of the time.
- **Left out** are folders that programs fill again by themselves (`node_modules`, `.venv`, `.next`, whatever `.gitignore`
  names) and the history of git. When a call deletes `.git` itself, it is kept.

## Whose change it is

The thread notes changes per call, so a chat, a helper, a machine and a step each know their own. Two cases are not sure:
a program went on after the work of the chat was over, or FLUJO itself was closed meanwhile. The person may have changed
the file then. Such a file is listed, but "Go back to here" leaves it as it is and says why.

## Bringing back

- Back is how a file was before the first of the chosen calls: a new file goes, a deleted one comes, a moved one returns to
  its name, a changed one gets its earlier content.
- **When somebody changed the file since, both stay.** The later one keeps its name and the earlier one lies beside it as
  `Name (2026-12-26 14.30).ext`.
- A file another program holds is named, and "Try again" does only these.
- Bringing back is a call of its own. "Keep it after all" and the undo of "Go back to here" take it back in the same way.

The person's own changes between two calls are never part of a call.

## Room

Earlier states take at most a twentieth of the disk, and at least 5 GB; numbers somebody set in an earlier FLUJO count
until they are given back. The oldest go first, also when the disk itself runs short. What is kept only in case takes no
more than half. A chat that is deleted for good takes its states with it. Every hour FLUJO clears away what nothing points
to any more.

When there is no room at all, work goes on. FLUJO then knows that it cannot bring a file back, and asks before one is
deleted. A damaged database is put aside beside a new one until its room is needed.

## Limits

A file changed by a program that runs outside the chat's folder and names it nowhere is not seen. A folder that is on
another computer is that computer's own. These are the cases "Commands may have changed other files too" stands for.
