# A FLUJO at rest does nothing

A FLUJO in which nothing happens reads no file and answers no request that asks "anything new?". It stays that way with
thousands of finished chats, teams and workflows and with several open windows. Four rules make it so.

## Pages are told what changed

`GET /v1/chat/stream` is the stream on which pages hear what is new. `changes=only` says which parts of the workspace
changed, for example `personas` or `automations`; `changes=too` says it next to the words of the chat list. The words
never carry the content: a page then reads its part again. A sign of life every two seconds is all that is sent at rest.

- The parts are listed in `src/shared/types/changes.ts`. `utils/workspaceChanges.ts` knows which stored things belong to
  which part, so an ordinary save needs no extra call. What is not saved, such as the state of a run, says `tellChange`.
- A page uses `useUpToDate(['personas'], refresh)`. When `refresh` fails or answers `false` it runs again after longer
  and longer pauses, and at once when FLUJO is back or its password was typed. `useUpToDate([], read)` reads once, but
  does not give up. A hidden window has no stream. When it is seen again, the first word
  says for how long each part has been the same, and only parts that changed meanwhile are read.
- All windows of a browser share one connection, because a browser allows only six to one address. It carries everything
  they want to hear: what changed, the chat list, each opened chat and what happens on the linked machines. The window
  that holds a lock has it. The others tell it what they want and how far their copies are, and it passes each word to
  whom it is for (`src/frontend/services/oneStream.ts`). When something is asked that the connection does not say yet, the
  new one is opened first and the old one closed once the new one speaks. When the window with the connection closes, the
  next one takes over and asks everybody again; when it does not answer, a window opens a connection of its own.
  Without HTTPS a browser has no locks away from `localhost`; then the windows agree among themselves
  (`src/frontend/utils/windowLock.ts`): one that waits asks every five seconds whether the holder still answers.
- When the stream breaks or is silent for two signs of life, the window tries again with longer and longer pauses and
  lets its pages read with every try, so they stay right without it.

A page may still ask on a timer while something it shows is running and has no event of its own, and stops when that ends.

## Lists come from small indexes

`utils/storage/collectionIndex.ts` keeps, for a collection of files, the few facts a list or a regular check needs. A save
or a deletion changes the entry with the thing itself. The chats keep more: [Conversation list](./conversation-list-index.md).
Both are built from one block, `utils/storage/folderIndex.ts`:

- The index of a folder is one file. It is written soon after a change, a long one a little later, and when FLUJO ends.
- After a start it is read at once and a list answers from it (`known()`). Meanwhile the time and the size of every file
  are compared, and only the files that are different are opened. What was different is told like a save, so a page that
  is open reads its list again.
- What must not miss anything waits for this comparison (`checked()`): a regular check, or looking for one thing.
- A missing or damaged index, or one of another version of FLUJO, is made again from the files.

An index is read and written in short turns (`utils/shortTurn.ts`), which all long work shares. Something that goes
through thousands of things waits for `shortTurn()` after each or uses `inShortTurns`, and calls that nobody waits for start with `inTurn`, so
nobody else waits for more than a moment.

The same indexes keep FLUJO quick with much data: what looks one thing up asks for that one, and a page opens only the
records it shows. Where files are read one after the other, `utils/readAhead.ts` reads a few at a time.

## A page never waits for what it lists

A page is answered with what FLUJO knows already. The start of FLUJO, an app, a machine or a provider that still has to
say something is asked beside the answer, and `tellChange` tells the page when that made a difference:

- Automations are listed from their file before they are armed; until then `status.notArmedReason` is `starting`.
- `GET /api/mcp/status` gives the state of all apps in one answer and asks none of them.
- `GET /api/fleet` gives what each machine said last. `?refresh=1` waits for all of them.
- `GET /api/model/allowance` gives the known numbers. A window then has the old ones checked (`onlyOutdated`), and windows
  that ask at the same moment share one check.

## Regular checks look at open work only

Goals, workflows, teams and questions to people are checked every minute from these indexes, so finished ones cost
nothing. The improvement worker sets one timer for the time the next work is due. Fleet's checks use `lookRegularly`:
after a look that found nothing to look after they rest until a Fleet file is written.

The hourly jobs that pack and clean up use `lookWhenSaved`: a job rests in a workspace in which nothing was saved since
it ran last, and looks there once a day for what became too old meanwhile. The cleanup of the history of Personas also
rests for each Persona by itself, until one of its records is saved or the next one is old enough.

All of this follows what FLUJO itself saves. When a second FLUJO works in the same folder, or somebody changes a file by
hand, the first one sees some of it only after its next start: its regular checks, the lists that come from an index,
such as the tickets, and the settings with which it connects an app.

What keeps the computer awake while something works (`services/stayAwake`) looks every ten seconds, but only into memory:
at rest it reads no file and no program of it runs.

A start follows the same rule. Automations wait only for what is not finished: the Personas that were at work when FLUJO
ended (each says so itself) and the dispatches that are not settled (their index says so at once, also after an update).
Finished work is not opened for it. Whatever has to go through all that Personas have ever done, such as their goals and
what one at rest may have left half done, comes after the automations and holds nobody up.

## One asks for all

Cloud machines and linked FLUJOs cannot tell us what changed. `services/fleet/watching.ts` asks them once for all open
Fleet windows, only while one is open, and with pauses that grow from 30 seconds to 5 minutes while the answers stay the
same. It keeps what they said last, so a window that is opened later hears of what changed while nobody looked. Each
machine finds the newest page of chats in short turns instead of sorting its whole history at once. What a person changes
here, such as an account or a name, says `fleet` where it is saved.

What waits for the person on linked machines is asked for by `services/fleet/askForMatters.ts` in the same way, only
while a window shows the open matters.

## Checking it

`npm run journey:at-rest` fills a throwaway FLUJO with 10,000 chats, 200 personas with 1,000 records each, 500 finished
teams and workflows and 50 meetings, opens four windows and counts for an hour what is read and asked. It prints where
each read came from. New data costs FLUJO some work once, so the count begins when each hourly job has looked at it.
