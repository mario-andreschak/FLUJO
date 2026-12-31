# Tool result size limit

Some tools answer with a lot of text: a long log, a big web page, a whole
file. By default FLUJO hands every tool result to the model **whole**, so the
model sees exactly what the tool said.

Sending a lot of text costs money and slows the run, and every later model
call sends the whole history again, so one large result is paid for on each
tool round. If that matters to you, pick a size: a result larger than it is
stored as a **run resource** instead. The model then sees the beginning and the
end of the result, plus a link (`flujo://run/...`). It reads the rest with the
`read_resource` tool, in parts if needed (`max_chars` and `start_char`), or
finds the part it needs with `search_text`, which returns short excerpts of a
stored result with their line numbers and character ranges.

A file in a result is not counted as text. A document (PDF, Word, Excel,
PowerPoint, a ZIP file) that a tool hands over is read as if you had added it to
a message: the AI gets its text, or pictures of its pages for a scan. That text
counts like any other. A file that is no text is named with its kind and size.

## Where to find it

**Settings → Running and limits → What the AI gets to read → Shorten long
results of tools.**

| Choice | What it does |
|---|---|
| Never | The default. Every result goes to the model whole, except the safety case below. |
| As it suits the AI model | A result may use a fiftieth of the model's context window, never less than 16 KB and never more than 64 KB. That is 16 KB for a 200,000-token model and 64 KB for a 1-million-token model. |
| 32 KB, 64 KB, 128 KB, 256 KB, 512 KB, 1 MB | Results larger than this are moved. |

The size alone decides; there is no line limit to set. A line limit saved in
FLUJO 3.51 or before (other than the 10,000 every workspace had) is still used
wherever a size limit is, and shown below with the button **Let
FLUJO decide**, which removes it.

The choice is saved at once. The next tool call uses it; runs already waiting
for a tool are not changed. A size set through the API that is none of these
(any whole number of kilobytes from 1 to 102,400) is offered too, so opening
Settings never changes it.

### Settings saved by an older version

The versions released in early December 2026 had the limit on by default,
with the automatic size. A workspace that never changed the switch is now at
**Never**. A choice made on
purpose stays: a switch turned on by hand, and a custom size picked while the
limit was on by default. From the next save on, FLUJO writes the switch down,
so a later change of the default cannot flip it.

## An agent's own limit

Each AI step of an agent can set its own limit, which wins over the
workspace setting for that step. On the page of the agent, choose the AI step
and open **More options for this step → How it uses tools → Large results of
tools**:

| Choice | What it does |
|---|---|
| As in Settings | The default. The step follows Settings → Running and limits. |
| What fits the AI model | The automatic size for the step model's context window (16 KB to 64 KB), even when the workspace is at Never. |
| Up to a size of your own | **Size in kilobytes**, a whole number from 1 to 102,400. Another number is not saved, and the field says so. |
| Always in full | Results stay in the conversation, even when the workspace has a size. The safety net below still applies. |

The choice is saved with the agent (the step's `toolResultLimit`), so it
travels with copies, packages and exports. In an agent description (FlowSpec) the same choice is
`"toolResultLimit": "auto"`, `"off"` or a whole number of kilobytes.

## Safety net, even at Never

A single result may never take more than **half of the model's context
window**: it would leave no room for the rest of the conversation and the
answer. A bigger result is still moved, with a note telling the model it was
too large for its context window. The model keeps as much of the beginning and
the end as fits in that half and can read the rest through the link. Without
this, the provider would refuse the request ("context too long") and the run
would have to shrink the history to recover. The same ceiling lowers a size
that is larger than the model can take (for example 1 MB on a 200,000-token
model, whose half is about 400 KB).

When a model does not state its context window, FLUJO assumes 131,072 (128K) tokens.
Then the safety ceiling is 256 KB and the automatic limit is 16 KB. With a
known window a 200 KB result (for example a long command output) reaches a
200,000-token model whole. Set the
context window on the model in **AI models** to get numbers that fit the model.

FLUJO counts four characters per token here, the same estimate it uses for
the rest of its context checks.

## Why the history is not shortened later

A provider such as Anthropic caches the start of every request. A call that
sends the same start as the one before pays about a tenth of the normal price
for it; a call whose start changed pays a surcharge to write it again. FLUJO
bounds a tool result **once**, when it is produced, and then sends the history
append-only: each request begins with exactly the bytes of the previous one.
Shortening old messages on every turn (the older "keep the last N messages"
behaviour) moved the start on each turn and made long agent runs several times
more expensive. Moving large results to a resource keeps that history small;
it is off by default because a result the model only sees in part surprised
people more than the cost of sending it whole. Somebody who saved
`historyKeepRecentMessages` keeps the older behaviour; Settings → Running and
limits shows it and can remove it. A conversation that
really outgrows the context window is still handled by summarizing or by the
overflow refit, once, when it happens.

`__tests__/model/wireHistoryAppendOnly.test.ts` drives several tool rounds
through the model handler and fails when a request does not start with the
exact bytes of the one before it.

## Which runs it covers

The same rule applies everywhere FLUJO hands a tool result to a model:

- FLUJO's own tool loop (OpenAI-compatible, Anthropic, Gemini, OpenRouter,
  Ollama and other request-and-answer models),
- Claude (subscription), Codex and Antigravity runs, where the model's own
  program calls FLUJO's tools,
- the tool broker for Persona and execution-extension runs, which also keeps
  its own fixed 64 KB transport limit,
- conversations reloaded from history after an edit or a split (with the limit
  and model of the step that produced the result),
- a tool call that waited for your approval: it uses the conversation's store,
  the step's limit and the run's own owner, exactly like a call that needed no
  approval. A Bash session such a call starts now ends with the run, too.

Where a moved result is kept:

- A run that saves its conversation keeps it in that conversation.
- A subflow that does not save its conversation keeps it in the nearest saved
  conversation above it, usually the chat that started it. Its model reads it
  with `read_resource`, and so can the chat's own model later. Nothing about
  the subflow appears in the list of chats.
- A run with no saved conversation above it (an agent an outside program calls
  as a tool, a trigger check, a Harness experiment) keeps it in a store of its
  own, `unsaved-<run>`. FLUJO removes that store when the run ends; the hourly
  clean-up removes any a crash left behind.

## How it is checked

- `__tests__/flow/toolResultLimitRunPaths.test.ts` runs real flows against a
  stand-in model: an approved call, a step's own limit both ways, a subflow
  that saves nothing (including reading the result back), a run with nothing
  saved above it, and the clean-up.
- `__tests__/architecture/toolResultBoundSingleRule.test.ts` fails when a place
  that sizes tool results skips the step's own limit.
- `npm run check:tool-result-limit` (`scripts/tool-result-limit-check.mjs`)
  drives a throwaway FLUJO in a browser with a local stand-in model: a new
  workspace shows **Shorten long results of tools** at **Never** and an agent whose tool returns about 110 KB
  gets all of it; then it chooses **As it suits the AI model** and **32 KB**, runs the agent again and
  sees the `flujo://run/` link, checks the error for `0` KB on the agent's step,
  sets the step to **Always in full** and sees the full result instead. The
  `First-use journey` job of `verify-full.yml` runs it on the production build.
- `__tests__/flow/toolResultLimit.test.ts` covers the default, the move of old
  settings and the preset sizes; `__tests__/flow/boundToolResult.test.ts`
  sends a 200 KB result whole with the defaults and moves one larger than the
  whole context window.

## For administrators

The setting is stored per workspace in `run_resource_settings` (fields
`toolResultTruncationEnabled`, `toolResultLimitMode`, `toolResultMaxBytes`,
`toolResultMaxLines`). `GET` and `PATCH /api/tool-result-limit` read and change
it; `PATCH` refuses unknown fields and values outside the ranges above. Without
`toolResultTruncationEnabled` the limit is off, unless the file has
`toolResultLimitMode: "custom"` with a valid `toolResultMaxBytes` (a size picked
while the limit was on by default). A settings file written before this setting
existed that sets `toolResultMaxBytes` by hand keeps that number as the size
used when the limit is switched on.
