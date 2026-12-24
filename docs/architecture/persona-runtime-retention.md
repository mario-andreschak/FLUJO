# Persona runtime retention policy

Status: **Accepted configuration; each workspace switches cleanup on by itself (#481)**

Decision owner: issue [#479](https://github.com/mario-andreschak/FLUJO/issues/479)

Related implementation: runtime compaction [#453](https://github.com/mario-andreschak/FLUJO/issues/453), guarded lease-history pruning [#478](https://github.com/mario-andreschak/FLUJO/issues/478), and the self-finishing rollout [#481](https://github.com/mario-andreschak/FLUJO/issues/481). Completion-triggered compaction from [#477](https://github.com/mario-andreschak/FLUJO/issues/477) was removed in #481: the hourly sweep is the only writer.

## Policy decision

The checked-in runtime policy is:

| Record kind | Age cutoff | Newest detailed records | Eligible terminal state | Storage action |
|---|---:|---:|---|---|
| Mailbox item | 30 days | 500 | `completed`, `rejected`, `coalesced` once delivered | Clear summary and payload reference; retain identity, state, timestamps, idempotency key, and admission digest. |
| Activity | 30 days | 200 | `completed`, `cancelled`, `error` | Clear instruction context, entry payload, resource/error/outcome references from the daily record; retain identity, state, lease/recovery, outcome, and audit fields. |
| Flow dispatch | 30 days | 200 | `completed`, `cancelled`, `error` with settled projections | Clear execution inputs and transient routing/resume details; retain request/idempotency digests, admission/activity linkage, the result of a memory upkeep and how far it read, state, and timestamps. |
| Specialist call | 30 days | 200 | its Activity is terminal | Clear the Flow snapshot, output and error; retain the receipt and a payload digest. |

The policy values are checked-in constants in `compactRuntime.ts`. They are deliberately independent of behavior maintenance's separate 30-day/newest-100 policy. There are no environment overrides; changes require code review with storage, recovery, audit, and latency evidence.

Age and rank are joined by OR: an eligible record is compacted when its timestamp is strictly older than the cutoff (`timestamp < now - retentionMs`) or its zero-based newest-first rank is at least the configured cap. A record exactly at the cutoff remains detailed. Equal timestamps are ordered by descending record ID, which makes repeated sweeps deterministic.

A record is rewritten only when nothing unfinished still uses it and its cleaned-up form passes the stored schema with every identity field unchanged. Size does not matter: a record with little detail grows slightly when it gains its marker, and skipping it would keep it detailed forever (#1658). Each sweep writes at most 100 records per collection and Persona. Partial sweeps are safe to retry because compacted records are excluded from later writes.

## The whole records stay readable

Cleaning up only decides what daily work loads. Before a sweep makes records short it puts the whole ones away in packed files, `db/persona-history/<persona>/<collection>/<day>/<number>.json.gz` (`wholeRecords.ts`). When that fails, nothing is made short and the next run tries again. The short record's `compactedAt` names the day, so a look at the details reads the file of that day and nothing else; sweeps, starts and admissions never open these files. A call to an ability that is repeated after its record was made short gets its result from there.

The files stay as long as the Persona, are part of the recovery copy and go when the Persona is deleted for good. Details that FLUJO versions before this one removed cannot be brought back; the page says so.

## Execution and persistence

Each workspace either measures (`shadow`) or cleans up (`active`). It starts by measuring and moves between the two by itself, as described in [persona-runtime-retention-rollout.md](./persona-runtime-retention-rollout.md).

While cleaning up, the hourly sweep rewrites mailbox items, Activities, dispatches and specialist calls under the Persona runtime lock. Every write needs a grant from the rollout control, which re-checks the stored mode before each record. The dispatch adapter uses the shared schema-validating persistence path, so compacted records reload through the same schema used by dispatch and reconciliation.

A compacted mailbox item keeps `admissionDigest`, a SHA-256 digest of the admitted request (the fields an idempotency key promises not to change). A retry is compared with that digest, so it is still recognised as the same request after `summary` and `payloadRef` were removed, while different work under the same key is still refused.

One sweep passes one timestamp to every collection. Work is bounded per collection and never runs on mailbox admission, delivery or Activity completion.

A failed write leaves that record old or cleaned up: it is left aside and tried again on the next run, and the rest of the run carries on (a new file-system error stops that collection until the next run). Partially completed sweeps are safe to retry.

## What an agent reads of its own past

- Memory upkeep reads a chat from where its last completed run ended, 100,000 characters at a time, and asks again for the next part. `read` in the plan of a run says how far the chat is read once that run has completed, so a run that failed or was cut off by a crash moves nothing. After a failed run the next one gets half as much, by itself after a pause that doubles each time, or at once with the next work in that chat. When one small part is left and still fails, a run passes over it and reads what follows: only if that works is the part left out, and the history says so.
- A goal keeps its newest ten notes about failed approaches in its own record, uncut, and every round sees them. `work_item_list` with `attempts_of` lists every attempt there ever was, page by page.
- The instructions hold the notes that are always in mind up to about 10,000 tokens. The notes that did not fit are named with their beginnings, and `recall` reads them; its `next_offset` leads to the rest of every search. `GET /v1/personas/{personaId}/memories` takes `limit` and `offset` and names the next offset in the header `X-Next-Offset`.

## Lease-history boundary

Lease history is not part of soft cleanup: its small records gain nothing from it. `prunePersonaLeaseHistory` is the #478 deletion path. It has no switch of its own: it runs only while the workspace's measured cleanup is "active", as described below. It may take out count-excess `released` or `expired` acquisitions only after the current authority head, ownership, fencing-token history, and referenced terminal Activities are proven under the runtime lock. It retains the newest 1,000 terminal acquisitions by default and limits each sweep to 100. What it takes out is put away first in the same packed files, by the day it began.

Runtime event segments stay as long as their Persona. Reading skips closed segments by their sequence numbers, so an old log costs disk space, not time.

This separation keeps soft cleanup from ever authorizing irreversible audit deletion.

## Rollout and rollback

There are no rollout stages to run by hand. Each workspace measures for at
least a week, switches cleanup on when its own runs pass the rules, and switches
back on any anomaly. Going back stops new writes at once; records already made short
stay short, with their whole form in the packed files. Lease pruning stays off by default and is not part of this
rollout.
