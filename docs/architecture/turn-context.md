# Turn-based context: a request never grows with the chat

Issue: #1877. Replaces the trimming chain described in "What it replaces".

## The rule

Every model request has a size set by **one budget**, never by how long the
chat has run. A chat with 100,000 messages and 50 million characters sends a
request of the same size as a chat with 100 messages. This holds for normal
chats used for days, Ultrateam helpers woken up hundreds of times, API models
and the Antigravity, Codex and Claude CLIs.

## Why the old design kept failing

FLUJO kept the canonical history and rebuilt a provider view of **all of it**
on every request, through seven separate steps (session probe, summary,
observation masking, wire aging, Codex cap, Antigravity cap, window preflight,
emergency refit, overflow retry). Each step had its own unit, its own limits
and its own exits. Their shares were never added up (kept user turns 35 %,
observations 40 %, receipts 20 %, narrative 12.5 %, tail 15-25 %), about
fifteen exits sent the full history on, and several parts grew with the chat:
one receipt per removed tool call, every user message containing "no", "only"
or "nicht", and the tool calls of one long turn.

Codex, Claude Code, Gemini CLI and OpenCode all do the opposite: one trigger,
one operation, and the result **replaces** the old history for every later
request. They never redo a summary they already wrote.

## The model

A **turn** is one user message (or wake-up) and everything up to the next one:
the agent's tool calls, their results and its final reply.

A **checkpoint** records, per conversation and process node:

| Field | Meaning |
|---|---|
| `boundaryId` | Last canonical message the checkpoint covers. |
| `summary` | Running summary of the folded messages, bounded. |
| `summarizedThroughId` | Last folded message the summary covers. Behind the boundary only after a failed summary; the next fold summarizes everything from there. |
| `rules` | The user's standing instructions, distilled, bounded. |
| `turns` | One short entry per recent folded turn: what was asked, what was answered, how many tool calls, where to find them. Bounded; the oldest entries fold into the summary. |
| `open` | When the boundary falls inside a turn: that turn's request id and one exact receipt per step it already took. |
| `archiveUri`, `archiveRanges` | Searchable archive of every folded message (`read_resource` with `search_text`) and its subtrees, so the next fold only adds to it. |
| `archivedThroughId` | Last folded message the archive holds. Behind the boundary only after a failed archive write; the next fold adds everything from there. |

Checkpoints live in the conversation state (`contextCheckpoints`, keyed by
node and view) and only move forward. A checkpoint whose boundary message is no
longer in the chat (after a restore) is dropped and rebuilt. Editing a message
of a paused chat (`edit-state`) drops every checkpoint whose boundary is at or
after that message (`checkpointsAfterEdit`), so the next request folds again
from the edited text instead of quoting, summarizing and archiving the old one.
The canonical history is never changed.

A copy of a chat that begins with every message a checkpoint covers keeps the
checkpoint, with an archive among its own files (`checkpointsForCopy.ts`). So
nobody pays for reading a long chat again because one message was corrected, and
the copy misses nothing when the first chat is deleted. When the archive cannot be
copied, the next roll of the copy writes one from its messages.

Code: `src/backend/execution/flow/context/` (`budget.ts`, `turns.ts`,
`checkpoint.ts`, `archive.ts`, `archiveFiles.ts`, `turnContext.ts`,
`wireContext.ts`, `checkpointsForCopy.ts`).

## Building a request

```
system prompt and tools
checkpoint block:   rules  |  summary  |  turn entries  |  steps already taken  |  archive pointer
the request of the turn under way, word for word (when the boundary is inside it)
messages after the boundary, word for word
```

The person's request always arrives as their own message, never only inside
the summary block.

Work per request is proportional to the messages after the boundary, never to
the whole history. `context/stepPart.ts` takes that part of the chat first,
and everything that prepares the request (records of the wire, skills, plans,
files, counts, the archive of the request) gets only this part. When the part
does not fit any more, for example with a smaller model or after the messages
of a checkpoint changed, `wireContext.ts` goes back to the whole chat. What is
asked of a whole chat at every step, such as where a tool result stands, is
answered from what was found before plus the new messages (`grownChat.ts`).
The first summary of a very long chat still reads all of it once, in short turns.

## One budget, one measure

`budget = min(model window - output reserve, transport cap)`:

- API models: estimated tokens against the model window (a limit the provider
  stated in a refusal also counts, as today).
- Antigravity: characters of the one flattened `agy` prompt, cap 220,000.
- Codex: characters of one `turn/start`, cap 980,000.

The measure returns a **fill** (1.0 = full) so all routes share one allocator.

### Counted the provider's way

FLUJO estimates four characters per token. In the real check on Claude, a
chat of documents full of numbers counted twice that: 281,000 tokens where
FLUJO estimated 135,000. So each reply's own count of the request it answered
(`contextUsage.promptTokens`) calibrates the next one: when the provider
counted more than FLUJO estimated for the same messages, the model-window
limit shrinks by that ratio (never grows, at most eight times). A window the
model reports about itself (Claude Haiku 5.5: 1M, Codex: 258,400) replaces
the 200,000 default when none is configured; a configured window still wins
when it is smaller. Antigravity reports no counts; its character cap is what
binds it.

The checkpoint keeps the layer sizes it was made with, so it is sent byte for
byte the same while the measured ratio moves a little between turns. It is
redrawn smaller only when the budget shrinks by more than a fifth.

| Layer | Share of the budget |
|---|---|
| Rules | at most 8 % |
| Summary | at most 12 % |
| Turn entries | at most 10 % |
| Steps already taken in the turn under way | at most 5 % |
| Messages after the boundary | the rest; about 25 % right after a roll |

Each layer is cut to its share deterministically (newest kept, a pointer to the
archive for the rest; the rules also keep their earliest prohibitions and
permissions, see step 5 below). The shares add up to 100 % by construction.

## Rolling a checkpoint

When the request's fill passes 75 %, the checkpoint rolls forward before the
request is sent:

1. The new boundary is the earliest **turn boundary** that leaves the newest
   turns (about a quarter of the budget) after it. A single turn bigger than
   that rolls at a **step boundary** inside the turn (after a complete tool
   call and its results; never between a call and its result, never right
   after a request). A person's `/compact` rolls at the newest safe boundary.
2. The newly folded messages are added to the archive as one balanced subtree;
   32 subtrees of one level merge into one of the next, so search stays a short
   walk after thousands of rolls. A message larger than one stored file is
   archived in parts. When an archive write fails the roll goes on: the
   checkpoint keeps the old archive, records how far it reaches
   (`archivedThroughId`) and says so in the request, and the next roll adds
   every message from there, so a failure only delays the archive.
3. Each folded turn gets a deterministic entry, with no AI involved.
4. An AI summary request merges the previous summary with the turn entries and
   step receipts it does not cover yet (never raw tool output), its input
   bounded to 40 % of the budget. Usually it was written before the roll, see
   "The next summary is written ahead". If no AI summary is available (offline
   model, refusal, five minutes over), the deterministic entries stand in. **A
   summary failure never blocks a request.** The checkpoint then keeps the old
   summary, records how far it reaches (`summarizedThroughId`) and says so in
   the request, and the next roll summarizes every turn from there, oldest
   first, in as many requests as the 40 % asks for. When a request with owed
   turns fails, a part of them is asked for again. Only when that fails too and
   a later request works does the summary go on without that part, so a turn
   the model refuses never stops all later summaries, and one failure never
   loses a turn.
5. Rules are taken from the folded user messages that set one, never from
   the AI summary. The same rule said again counts once, where it was last
   said. Within the rules share, the earliest rules that forbid or allow
   something keep up to half and the newest rules the rest
   (`standingRulesWithin`), so the first "never" of a long chat is not crowded
   out by later instructions, and the latest word still arrives.

A roll frees at least half the budget, so the next roll is far away and the
request prefix (system, tools, checkpoint block) stays byte-identical between
rolls: the provider's prompt cache keeps working.

### The next summary is written ahead

The AI summary is the only slow part of a roll. So after a reply that brings
the request to 80 % of the roll point, FLUJO writes the summary of the next
roll in the background (`prepareNextFold`), for the boundary that roll will
have, and keeps it beside the checkpoint (`preparedFolds`). Nothing in the
request changes until the roll, so the provider's prompt cache keeps working.

- The roll uses it when it goes on from the same checkpoint and every message
  it covers still reads the same (a fingerprint, `source`). After an edit, a
  restore or a `/compact` it no longer fits and is not used; `/compact` also
  ends one still being written.
- It is saved with the chat, so it is still there after a restart.
- A request that has to roll while it is being written waits for it instead of
  writing the same summary again, at most five minutes, and Stop ends both.
- A checkpoint whose boundary is gone, because the person went back in the
  chat, is removed by the next request, so the summary written ahead starts
  from the same place as the roll.
- When it is missing or failed, the roll writes the summary itself. It is
  tried once per roll.
- It gives way to a change of its AI model.
- The person's own AI server (Ollama, llama.cpp: this computer or the home
  network, `ownServerOf`) often answers one request at a time. There it is
  written only once the run has ended, and the next request to that server
  calls it off (`letRequestGoFirst`) unless a chat already waits for it. The
  next reply starts it again; at the latest the request that has to roll writes
  it, and the last line of the chat says "Making room in the chat".
- Subflow helpers, Persona chats and runs that nobody watches (automations)
  prepare one only while their run goes on: nothing may be saved for the first
  two after it, and nobody would wait for the summary of the others.

### Settings that move the fold points

Read in `handlers/resolveEffectiveCompaction.ts`, applied in `wireContext.ts`:

| Setting | Where | Effect |
|---|---|---|
| `compactionMode: 'off'` | step | That step never folds. |
| `compactionThreshold` | model | Rolls once the request reaches this many tokens. |
| `compactionThresholdPercent` | model, then `settings.context` | Rolls at this share of the model window. |
| `compactionKeepTokens` | step, then `settings.context` | About this many tokens of the newest history stay word for word after a roll. |

FLUJO works both out from the model window, so nothing asks for them. Values
saved in the settings are used, and Settings → Running and limits shows them
with a button that removes them. Every save also writes them under
`experimental`, where FLUJO 3.51 reads them, and that record decides when the
settings are read. Whoever edits the settings file itself changes the value there.

They can only make a roll come earlier (never later than 75 %, never earlier
than 20 %) and keep less (never more than a quarter, nor more than a third of
the roll point; at least 2 %). The global `compactionBufferTokens` of the old
chain is no longer read; settings saved with it load as before.

## The guarantee

- Every layer is bounded by its share.
- The messages after the boundary are bounded by the roll trigger.
- The one thing a roll cannot shrink is a single message larger than the
  budget (a huge paste or tool result). It is stored whole as a run resource
  and sent cut to at most half the budget, with a pointer to the rest (a tool
  result can be read on with `read_resource` and `start_char`).
- A final exact measure of the assembled request checks all of it.

So the request fits, unless the model's budget is smaller than the system
prompt and tools; then the existing transport checks withhold optional tool
schemas as before.

## CLI sessions

`agy`, Codex and Claude CLI sessions keep their own history between turns and
FLUJO sends only the new messages while the session's prefix matches (as
today). A roll changes the prefix, so the next request starts a **fresh**
session from the checkpoint view, which fits the CLI's prompt cap by
construction. A CLI session therefore never holds more than one budget's
worth of history, however long the chat runs.

The tool list never changes at a roll or when a result is first stored: every
step of a saved chat offers `read_resource` and `list_mcp_resources` from its
first turn (`ProcessNode.prep`), because the archive and stored results are
read with them. Otherwise the turn after the first stored result would change
the tools and start one more fresh session.

## What it replaces

The first pull request (#1882) routes every model call through the checkpoint
path. The follow-up removed the code no request reached any more: the
projection summarizer (`compactWireProjection`) with its observation-masking
epochs, multi-level summary ranges, exact-digest artifact reuse and the saved
summary cache (`compactionState`, dropped when an old chat loads), the
protected-user-turn rules and Anthropic's native summary request. That one does
not come back: FLUJO writes one kind of summary for every provider, so a chat
can change its AI at any time, while Anthropic's own summary can only be read
by Anthropic. The `/compact` preview now runs the same fold plan as the request
(`planForcedFold`), so it shows what will really be folded.

These stay as safety nets: `compactForWire` aging, the Codex and Antigravity
transport refits, the window check in `providerWire.ts`, the emergency refit
with its receipts and the provider overflow retry. The summary of a resumed
subflow session (`sessionTranscriptPolicy.ts`) keeps its own small summarizer
in `handlers/summarizingCompaction.ts`.

## Test that keeps it honest

`__tests__/model/turnContext.scale.test.ts` builds a 100,000-message,
51-million-character chat (2,000 turns of 24 tool calls, standing rules) and
checks, for an API model with a 1M window, the Antigravity CLI, the Codex CLI
and a 200k-window model: one request for the whole saved history fits; a chat
growing to that size in 100 steps fits every time; the cost per request does
not grow with the history; the prefix is unchanged between rolls; the newest
message is always sent; no tool call is ever separated from its result.
`__tests__/model/turnContext.test.ts` covers long single turns, oversized
messages, summary failures, summaries written ahead, `/compact`, standing rules
and the archive. `__tests__/model/wireContext.test.ts` covers when a summary is
written ahead, waited for, called off and saved.
