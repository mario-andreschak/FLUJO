# Execution statistics

FLUJO records local, metadata-only execution statistics; the page Usage shows them. The event contract is versioned in `src/shared/types/statistics.ts`, and every event is rebuilt from an explicit allowlist before it can be persisted. Readers ignore malformed records and unknown schema versions.

## Storage and lifecycle

Events are appended as one JSON object per line beneath `db/statistics/`, partitioned by UTC day as `YYYY-MM-DD.jsonl`. Writers of one day take turns, so concurrent runs retain their event order without blocking other days. Recording is best-effort: a failure while writing, adding up or packing never rejects or changes a flow execution.

A finished UTC day is added up once:

| File | Holds | Kept |
| --- | --- | --- |
| `YYYY-MM-DD.jsonl` | every record of the day | until the hourly clean-up packs it |
| `YYYY-MM-DD.jsonl.gz` | the same records, packed | until the disk is nearly full and removing leftovers of deleted chats was not enough; then the oldest go first, as many as it needs, and none when all together would not be enough |
| `runs/YYYY-MM-DD.json.gz` | every run of the day with its calls added up per quarter of an hour | for good |
| `totals/YYYY-MM-DD.jsonl` | the totals of the day, then one line of rows per dimension | for good |
| `columns/YYYY-MM-DD` | the same runs and calls in lists of numbers, for questions with a filter | until the disk is nearly full; they go before any packed records and are made again once there is room |
| `months/YYYY-MM` | the totals of a finished month: without a filter, and for each single AI model, agent, app, person and machine | until the disk is nearly full; they go after the columns and before any packed records, and are made again once there is room |
| `today.json.gz` | what was added up of today, and up to which record | until the day is over or its records are replaced; it is written again as the day goes on |

The `runs`, `totals` and `columns` files are made on the first question about a day or by the clean-up, which runs right after the start and then every hour. It also makes the `months` files, from the columns of their days. It rests after each step for as long as the step took, so work that waits always gets its turn. The files name the format and the records they were made from, so a missing, damaged or outdated one is made again by itself, also when a late record joins a finished day. Packed records are deleted only after the `runs` file of the day was read back. From then on that file is the source of the day: its totals and columns are made from it, and a record that still comes late is added to it. Columns and months are never written while the disk is nearly full, and a day is saved also when they cannot be. Deleting an agent with memory also deletes the files of the months it worked in; the next clean-up makes them again without it. When the records of a day made room and the file of its runs is damaged, its totals still count without a filter; a filter then finds nothing on that day. Only the list of single tool and helper calls ends there, and the answer says from which day on it is complete (`recordsFrom`).

Each record of a run also names what the run was for (`run`: source, flow, planned execution, chat, person, parent run, flow revision and when it started), and a tool call names the machine its app runs on when that is another one (`machineId`).

Each event adds a small, bounded number of optional fields (correlation ids, revision fingerprints, byte counts, a cache outcome, and phase durations). Every field is a scalar or a fixed-key record, so partition growth stays proportional to the number of runs, attempts, tool calls, and subflow calls rather than to payload size. If a workload produces unacceptable partition growth, reduce dimension cardinality at the producer; payload capture is never an option.

## Safe event contract

Schema version 1 supports:

- `run.started`, `run.paused`, and `run.finished`
- `node.visit`
- `model.attempt`
- `tool.invocation`
- `subflow.invocation`
- `scheduler.fire` with `fired` or `queued` admission outcomes
- `scheduler.skip` with a classified skip reason

Records contain only allowlisted IDs, display names, sources, outcomes, durations, numeric usage, and permitted correlation IDs. Optional metadata is omitted when unavailable rather than inferred.

### Schema compatibility and replay

All fields added after the first release are OPTIONAL additions to schema version 1:

- correlation: `invocationId`, `attemptId`, `parentRunId`, `parentNodeId`, `childRunId`;
- revision: `revisions.flowRevisionId`, `revisions.promptRevisionId`, `revisions.nodeConfigRevisionId`, `revisions.toolDefinitionRevisionId`;
- payload metadata: `payload.requestBytes`, `payload.responseBytes`, `payload.requestChars`, `payload.responseChars`, `payload.requestCategory`, `payload.responseCategory`;
- cache: `cacheOutcome`;
- timing: `phases.<phase>`;
- what a run is for: `run`; where an app runs: `machineId`.

Older version-1 records therefore replay unchanged, and records that carry the new fields are readable by any version-1 reader. Unknown schema versions are still rejected outright. A future change whose meaning is incompatible with version 1 must raise the schema version and add an explicit normalizer rather than redefining an existing field.

Correlation and revision identifiers are bounded to 128 characters and a conservative character set; numeric metadata is finite, non-negative, and capped by `STATISTICS_MAX_METRIC_VALUE`. Content types are normalized to the fixed categories `json`, `text`, `image`, `audio`, `video`, `binary`, `multipart`, `empty`, and `unknown`; raw MIME strings are never persisted.

### Exclusions

Prompts, messages, completions, tool schemas, tool arguments/results, trigger context, URLs, raw provider errors, API keys, encrypted credentials, and decrypted secrets are never part of the statistics schema. Events may retain only an allowlisted categorical `errorClass` (for example `provider` or `rate_limit`); aggregation exposes these as count-only `errorClasses`, never as error messages, stacks, or payload. The statistics service logs only bounded diagnostics such as event type, partition day, and invalid-record count; it does not log the rejected record or runtime payload.

Payload metadata describes SIZE and SHAPE only. A request of 812 bytes categorized as `json` is recorded; its content is not read into the event, not hashed into the event, and not retained anywhere.

Credential grouping uses an installation-local HMAC key stored beside the statistics data. Only a fixed-format opaque fingerprint is included in events and aggregate filters; neither the credential nor the HMAC key is serialized into event records or logs.

### Revision fingerprints

A revision identifies a saved configuration, not a run. Where an immutable saved id exists it is used directly. Otherwise `statisticsRevisionId()` derives an opaque `rev_…` fingerprint with the same installation-local HMAC key used for credential fingerprints, so a fingerprint cannot be reversed to its configuration and cannot be correlated across installations. The fingerprinted material (flow graph, prompt/template configuration, node configuration, tool definition) is never persisted.

## Counting semantics

- **Logical run:** counted once per `runId`, even when provider retries produce multiple `model.attempt` events or a paused run later resumes. A run that started but never reached a terminal or paused record is counted in `runsIncomplete` and is excluded from successes and failures.
- **Provider attempt:** every attempt is counted. Retries of one logical model call share an `invocationId` and each carry their own `attemptId`; a repeated `attemptId` is treated as a duplicate observation and dropped.
- **Tool invocation:** one logical invocation per `invocationId`. When both `ModelHandler` and a self-orchestrating adapter observe the same call, the duplicate is dropped instead of double counted.
- **Subflow call:** parent-side metadata recorded under the PARENT `runId`. The child reports its own lifecycle under its own `runId`, so a subflow call never inflates logical-run totals. `cancelled`, `timeout`, and `incomplete` outcomes are counted in `subflowIncomplete` and are neither successes nor failures.
- **Background helper:** its call is recorded when the helper ends, which can be days after the parent run was counted. The part of that later day keeps a copy of the parent run (found by its start), so filters and rows see one run that made the call. The run itself stays counted on its own day.
- **Scheduler admission:** `scheduler.fire` remains event-level metadata and does not inflate logical-run totals. `scheduler.skip` is the canonical source for scheduler skip counts.

## Timing boundaries

Durations are measured with a monotonic clock. Phases record REAL measured boundaries only; an unavailable boundary is omitted instead of estimated.

| Phase | Meaning |
| --- | --- |
| `queue` | Time spent waiting before work started. |
| `approval` | Time spent awaiting an approval decision. |
| `provider` | One provider/network call, inclusive of transport. |
| `tool` | One tool invocation from dispatch to result. |
| `narration` | Narration work where the adapter exposes a boundary. |
| `engine` | Engine overhead where a boundary is measurable. |
| `subflowWait` | Parent-side wait before a child subflow starts. |
| `subflowExecution` | Child subflow execution observed by the parent. |

Phases may OVERLAP (a `tool` phase can contain a nested `subflowExecution` phase), so aggregates report each phase independently and phases must never be summed into a single wall-clock total.

## Cache semantics

`cacheOutcome` is explicit, not derived from cached-token totals:

- `hit`, `miss`, and `write` each count one cache REQUEST and form the hit-rate denominator;
- `mixed` counts one request and contributes to both hits and writes;
- `unknown` and `unsupported` are counted in `cache.unknown` and are excluded from the denominator, so a provider that cannot report cache behaviour never looks like a 0% hit rate.

Cached and cache-write token totals remain available separately under `usage`.

## Aggregation

A question without a filter, or with one AI model, agent, app, person or machine, takes the finished months it covers as a whole from their `months` files and reads only the days around them, so its cost does not grow with the number of calls. A list of all chats never uses them, because chats are the longest rows by far. A month whose days changed since is not used until the next clean-up has made it again.

Other whole finished days are answered from their `totals` files without filters, and from their `columns` files with any: that runs through short lists of numbers and looks at no single run, so any number of filters works the same way. While the columns of a day are missing, damaged or outdated, its `runs` file answers instead, and the next clean-up makes the columns again, one day after another. As long as a question had to take such a longer way, the answer says `isPreparing`: the numbers are right, and the page tells the person that they will come faster soon. The two days a time zone cuts out of UTC days are always answered from the `runs` files. Today is read on from where the last question stopped. That place is also kept in `today.json.gz`, so the first question after a start only counts what was recorded since. A run that worked past midnight is put together again from its days and counts once, with the outcome it had in the end.

Days are those of the person who asks: `timeZone` takes an IANA name such as `America/Bogota` and follows its clock changes, so a day may have 23 or 25 hours. Without it, or when this server does not know the name, days are UTC days; `timeZone` in the answer names the zone that was used.

Records are deduplicated by event id and grouped by logical `runId`. Run-level filters apply to the run; model, provider, credential, node, tool, app, machine, subflow, cache, and content filters include a run when at least one matching contribution exists, and only matching contributions supply the corresponding metrics.

Aggregates report counts, failure counts, duration metrics (count/total/average/p50/p95), token usage, cache totals with an explicit denominator, tool request/response size metrics, classified failure counts, normalized content-category counts, and phase timings, both overall and per day. Percentiles exist for the whole range only and are within one percent of the exact value. Rankings are produced for flows, planned executions, models, providers, credentials, nodes, tools, subflows, revisions, apps, machines, personas (agents with memory), people, and chats.

Ranking order is user-selectable (`sort` and `direction`) and always deterministic: the requested metric first, then the identifier as a stable tiebreak. Rankings and lists have no end: each answer holds a page of rows and a cursor to the next one, and paging goes on at the same place even when the numbers changed in between. Ranges have no longest length either. The finished days of a question are remembered for five minutes and today is added live.

## API views

`GET /api/statistics` keeps the local-request guard, the encryption-lock guard, generic error bodies, and `Cache-Control: private, no-store` for every view.

- `view=usage`: what the Usage page shows of the chosen days in one answer: the `total`, one entry for each day on which something happened (`daily`), the `costs` each AI service reported, and a table by one dimension (`by`, with `sort`, `direction`, `cursor` and `limit`). `firstDay` is the first day there are numbers for. What is left of the plans comes from `/api/model/allowance`.
- `view=aggregate` (default): aggregates, daily buckets, and the first 100 rows of every ranking except chats, with `rankingCursors` for those that go on. `rankings` (repeatable) names the only rankings that are needed; the others stay empty, and an empty value asks for none. The fewer, the faster the answer on a large history with several filters.
- `view=ranking`: further rows of one `dimension`, from `cursor` on. With `search`, only rows with these words in the name they have now or in their identifier, over all pages; several `search` find what fits any of them.
- `view=detail`: single runs, tool calls or subflow calls (`kind=runs|tools|subflows`), newest first, 50 per page unless `limit` says otherwise (200 at most per page), with `nextCursor` until the last one. Rows contain only allowlisted metadata — identifiers, outcomes, error classes, durations, byte counts, categories, and cache outcomes.
- `view=compare`: exactly two cohorts, each selected by revision id and/or its own date range, evaluated under the same dimension filters. The response returns each cohort's sample size and summary plus absolute and relative deltas for run count, run failure rate, run duration P95, tokens, tool calls, tool failure rate, provider failure rate, cache hit rate, and subflow failure rate.

In `usage`, `aggregate` and `ranking`, rows of AI models say how they are paid (`billing`). Rows of AI models, agents, helpers, steps and machines carry the name the thing has now, with what tells it apart when another one has the same name; a step also names its agent. Rows of AI services carry the service's own name. What no longer exists keeps the name it was recorded with.

A filter for an ID that nothing has is a valid question: nothing fits it.

Comparisons are OBSERVATIONAL: cohorts can differ in traffic, provider, retry, and source mix. Sample sizes are always returned, a cohort below `STATISTICS_MIN_COMPARISON_SAMPLES` runs is flagged, differing cohort ranges are flagged, and a percentage delta is `null` when the baseline value is zero.
