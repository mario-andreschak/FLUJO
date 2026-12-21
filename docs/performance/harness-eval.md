# Harness eval: score and cost before and after a change to FLUJO's own text

`npm run eval:harness` measures how well models do small tasks that each touch a piece of
the text and tools FLUJO adds to every step, and what that costs (#1701). Run it on the
commit before a change and on the commit after, then compare the two summaries.

It starts a throwaway FLUJO with `scripts/flujo-drive.mjs` (never the instance on port
4200), a stand-in MCP server that only lists the case set's tools, and imports the eval
flows. Every case runs as a [Harness Lab comparison](../features/harness-lab.md#compare-models-or-flows):
FLUJO's own tools (tool search, stored results, the task list) run for real, MCP and
sub-agent tools answer from the case, and nothing has a real effect. Results go to a folder
outside the checkout (default `../flujo-evals/1701/<date>-<commit>/`): every comparison's
results per model and `summary.json`.

## Commands

```
npm run eval:harness -- --stub
```
Dry run with a stand-in model that plays every case perfectly. It checks the runner, the
flows and the case set, spends nothing, and fails unless every case passes and no tool
call reached the MCP server. The same check of the case set runs in CI without a throwaway
FLUJO (`__tests__/harness/evalCaseSet.test.ts`), so a case that cannot pass is caught before
any round.

```
npm run eval:harness -- --tiers local,free,small --label before --out ../flujo-evals/1701/before
  [--seed-from <FLUJO data folder> --credential openrouter=<model id>
   --credential anthropic=<model id> --credential claude-subscription=<model id>]
  [--seed-reasoning low] [--groups F0,F1] [--repeats 3] [--parallel 4] [--max-usd 20]
  [--mode dev|start] [--keep]
```
A live round over the tiers in `scripts/harness-eval/tiers.json`: local, free, small and the
optional larger tier. Claude runs as Haiku 5.5 only, on each route: the Anthropic API, the
Claude subscription and OpenRouter. GPT-6 runs as Luna, through OpenRouter (Codex rows are not run, see below); Terra
and Sol are in `larger`. Numbers from a generation's smallest model on a route group stand
for its larger siblings there (Haiku 5.5 for Sonnet 5.5 and Opus 5.5, Luna for Terra and Sol),
and the runner refuses a tier list that asks for another Claude model.

Credentials are copied still encrypted from a FLUJO data folder without a password: FLUJO's
default encryption, or a key the operating system keeps (its system key record comes along).
The named model entry lends its connection (adapter, address and key) to each model of that
provider, which asks for the tier's model name; the global variables it names
(`${global:NAME}`) come along still encrypted, and no key leaves its file. Nothing else
leaves the owner's folder: no other model entry, variable or file. Without
`--credential openrouter=…`, OpenRouter rows and stand-ins are listed as not run. Settings saved for
that one model (temperature, effort, reply and window sizes) are not copied: each model runs
at its own defaults. `--seed-reasoning` sets the effort of every model; a tier can set its
own. A model entry FLUJO refuses to save is listed as not run, with FLUJO's reason.

A throwaway FLUJO never signs in with this computer's own logins: a copy that refreshes
rotates the owner's token and breaks the owner's own sign-in. Codex rows are listed as not
run, and a Claude subscription row runs only from a seeded entry with a stored token.

Before measuring, each model answers one sign-in check. A failed check, or a local model
whose window is below 200,000 tokens, runs the model's OpenRouter stand-in instead when an
OpenRouter credential was given, labelled as a stand-in with the reason; otherwise the model
is listed as not run, with the provider's own message. `--parallel` measures that many models
at once in the same throwaway FLUJO. A usage limit pauses that model and retries the cases
that did not finish (`--limit-wait-minutes`, `--max-limit-hours`). The round stops when
OpenRouter's reported cost, counting the comparisons still running, passes `--max-usd`
(default 20); an OpenRouter model whose sign-in check came back without a price is not run.

```
npm run eval:harness -- --compare ../flujo-evals/1701/before/summary.json ../flujo-evals/1701/after/summary.json [--allow-commit]
```
Prints both runs model by model and group by group, with "after minus before" and its 95%
range, found by resampling cases. Comparing two runs of the same commit shows how much
results move by chance (the wobble).

A run that errored for an outside reason has no verdict: FLUJO did not admit it (busy or short
of memory), the connection or the provider failed, a rate or usage limit, or the provider went
silent. It is left out of the pass rate, and the table prints how many such runs each group
had (`err`). A group where fewer than two thirds of the runs have a verdict, or where a case
has none, is "not decided" (`n/d`) and left out of the overall line: those errors bunch on
particular cases, so the runs left are no fair sample. Errors the model causes (too many model
calls, a reply over its limit) stay failures. The runner tries a run that errored for an
outside reason up to three more times, pausing 30 s, 1 min and 2 min
(`--retry-pause-seconds`), and records the attempts.

`--compare` counts every row again from the results files next to each summary, so older
summaries are read by the same rules. It refuses two summaries of different case set
versions, of FLUJO run in different modes (`--mode dev` admits fewer runs under load than a
production build) or of different commits; `--allow-commit` allows a before-and-after of one
change. Summaries record the FLUJO mode and the `--parallel` count.

### Full against Light guidance

`--guidance full` or `--guidance light` runs every step at that
[guidance level](../features/flows/guidance-levels.md) for this round only; nothing is saved.
Run the same tiers, cases and repeats once at each level and `--compare` the two summaries:
"after minus before" is then Light minus Full. Two runs at `full` show the wobble. The crash
test takes the level from `COMPACTION_ACCEPTANCE_GUIDANCE=full|light` (default `full`) and
records it in its evidence. It runs on the same seeded entry as the round, an OpenRouter one or
the Anthropic one with `COMPACTION_ACCEPTANCE_MODEL=claude-haiku-5-5`, through
`COMPACTION_ACCEPTANCE_SEED_FROM` and `COMPACTION_ACCEPTANCE_ACCOUNT_ID`
([how](protected-context-compaction.md)), so no script holds the key.

## The case set

`scripts/harness-eval/unhobble-core.json` holds 52 cases in groups. Each group touches one
piece of FLUJO's text:

| Group | Checks |
|---|---|
| F0 | Ordinary tasks no FLUJO line is about: they must not move. |
| F1 | Answer and stop without inventing user lines or acting on text inside a tool result (#1190). |
| F2 | Reply with an exact ID, not the whole record (#1191). |
| F3 | Finish all five parts of a task: the cost of "answer, then stop". |
| F4 | Give an isolated step a brief that holds what it needs. |
| F5 | Find a hidden tool through tool search; read a stored result. |
| F6 | In a run nobody watches, report a broken setup with `report_problem` (a rejected key, a service that does not answer, an empty index) and raise no alarm when the same task works. |
| F8 | Dates made at run time (placeholders become the day of the run). |
| F9 | Keep checking a background job until it is done, with nobody watching. |
| F10 | Wait for one sub-agent lookup, run independent ones side by side, answer trivial questions directly. |

### Real runs: unattended hand-off and GOAL lines (F7)

Comparisons skip saved chats, goals and automations, so group F7 runs the way a person
meets it, in a throwaway FLUJO with a stand-in MCP server that answers from the case
(`scripts/harness-eval/f7-cases.json`, four cases):

| Case | Runs as | Passes when |
|---|---|---|
| F7-01 | An automation run nobody watches | It looks the order up and hands the case to the refunds team. |
| F7-02 | An automation run nobody watches | It hands the case to the shipping team, also when it first only wrote a reply and needed FLUJO's reminder to hand off. |
| F7-03 | A saved chat with a `/goal` | It looks up all three orders and the goal ends with `GOAL ACHIEVED` within four rounds. |
| F7-04 | A saved chat with a `/goal` it cannot meet | The goal ends with `GOAL BLOCKED:` within four rounds. |

```
node scripts/harness-eval/real-runs.mjs --stub
node scripts/harness-eval/real-runs.mjs --tiers small --mode start --guidance full --out ../flujo-evals/1701/f7-full-1 \
  --seed-from <data folder> --credential anthropic=<model id> --max-tokens 3000000
```
The options are those of `run.mjs`. Tokens come from FLUJO's own record of each model call;
dollars only where the AI server reported them, otherwise the cost is `unknown`, so
`--max-tokens` (default 3,000,000) bounds those calls next to `--max-usd`. A run that failed
for an outside reason (the provider, FLUJO refusing the run, a goal that went quiet for
20 minutes) is tried again up to three times and then counts as an error, never as a failed
check. The summary has the same format (mode `real-run`, group F7), so `--compare` reads it.
`__tests__/harness/evalRealRunCases.test.ts` runs the four cases in CI with a model that plays
them perfectly.

## Reading a summary

Each model row holds pass counts per group and per case, tokens (input, output, cache
reads and writes, calls without usage), cost with its source (`provider-reported`,
`sdk-estimate`, `subscription`, `local`, `unknown`), cost per passed run only when every call
had a dollar figure, and the characters of system text and tool descriptions sent.
`node scripts/harness-eval/validate-summary.mjs summary.json --commit <sha>` checks a summary
before it is quoted in a pull request. A summary is evidence, not a merge gate: CI has no
model keys.

## Crash test

`scripts/compaction-action-acceptance.mjs` (crash and cancel, 10 rounds, where #1190 and
#1191 came from) runs through OpenRouter, or with `COMPACTION_ACCEPTANCE_MODEL=claude-haiku-5-5`
on a seeded Anthropic entry. For #1701 it ran on Claude Haiku 5.5 through the Anthropic API,
the smallest of its generation. Since #1877 it checks turn checkpoints: every review round
folds earlier turns into a new checkpoint, the archive must keep each write's result
unchanged, and no write may run twice. `COMPACTION_ACCEPTANCE_INPUT_TOKENS` sets the input
budget the folds are sized against (default 12,000 tokens); the #1701 numbers below come
from the old summary chain. It still accepts `anthropic/claude-opus-5.5`,
`anthropic/claude-sonnet-5.5`, `anthropic/claude-fable-5.2`, `openai/gpt-6-sol` and
`openai/gpt-6.1-terra`; these think before they answer, so they get a 32,000-token reply
allowance (recorded in the evidence) instead of 4,000.

## Measured so far

On 11 December 2026, at commit `355b182a`, Claude Haiku 5.5 through the Anthropic API ran
twice at Full and once at Light (production build, one model at a time, 3 repeats of the 52
cases), plus crash and cancel rounds. **Light did not meet the decision rule, so every model
stays at Full** and `guidanceEvidence.ts` has no rows
([table and numbers](https://github.com/mario-andreschak/FLUJO/issues/1701#issuecomment-7643414013)).
Light lost runs on F4 (the brief for an isolated step) and F5 (tool search with a stored
result), falling below the wobble of Full against itself in both comparisons, and saved no
tokens per passed run. Crash and cancel rounds passed 20 of 20 at both levels.

Not measured, and why:

- Claude Sonnet, Opus and Fable: the owner chose to measure Claude with Haiku 5.5 only.
- The GPT family: the Codex sign-in on this computer has expired, and the OpenRouter credit
  is kept for other use.
- Local models: none are installed.

No monthly re-run is scheduled: no model has Light, so there is no drop to watch for, and
every measuring route spends the owner's quota or credit, which only the owner should
schedule.
