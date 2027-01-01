# Resumable Subflow Sessions (Session Scope)

## Overview

A Subflow node can be visited more than once inside a single parent run — a retry loop
that re-invokes a "produce" child after a "validate" step reports a failure is the
canonical example. Every new Subflow node, however it is made, keeps one conversation
per caller-chosen key (`per-key`), so calling Process nodes can reuse a named child
conversation. For flows that repeat expensive work (long tool chains, large media
generation, multi-step research), this avoids re-doing the whole job when only a small
correction is needed.

Session scope lets a Subflow node **resume the same child conversation** across repeat
visits inside one parent run, so the second (and later) visit can say "here is what to
fix" instead of re-stating the entire task from scratch.

Every saved node names its scope, and nothing else has to be switched on. A node saved
before nodes named one starts a fresh child on every visit, as it always did: FLUJO
reads it as `per-visit` and writes that down with the next save
(`withSavedSessionScopes` in `src/shared/utils/subflowSessions.ts`). Hashes and
immutable versions leave `per-visit` out, so an agent saved both ways counts as the
same agent and accepted improvements and chosen earlier versions stay in place.

Inline `call_subflow_*` calls honor the saved memory choice inside a persisted
parent run. For keyed memory they accept the same optional `sessionKey` as a graph
handoff; the caller's key overrides the saved template. Summary mode and turn caps
also apply. A fresh visit, an unresolved key, an ephemeral parent, or explicitly
disabled conversation saving keeps an inline child ephemeral. Inline calls still
have no checkpointed graph join: an interrupted call must be retried.

For messages while a child is running, see [Subflow communication](../SUBFLOW_COMMUNICATION.md).

## Session scope options

| `sessionScope` | Behaviour | Status |
|---|---|---|
| `per-visit` | Every handoff/queue visit starts a brand-new child run with no memory of any prior visit. | Available |
| `per-run` | All visits to this Subflow node within one parent run share **one** child conversation; the second and later visits resume it. | Available |
| `per-key` (every new node) | One conversation per `sessionKey`. An incoming Process handoff may choose the key; reusing it sends the new task as a follow-up turn to that finished child conversation. Different keys remain independent. | Available |

## Session input mode

A resumable node may use `sessionInputMode: "resume"` (the default) to append the
new task to the full prior child transcript, or `sessionInputMode: "summary"` to
compact completed visits before appending it. Summary mode operates only on an already
valid child transcript; the incoming task is never included in the summarized slice.
If summarization fails or returns empty output, the original history is retained and
execution continues in resume mode.

An optional positive integer `sessionTurnCap` bounds retained logical turns for each
resolved session identity. A logical turn begins with one top-level child task and
includes its assistant/tool exchange. Before a new task, at most `cap - 1` completed
turns are retained, so `cap: 1` keeps metadata plus only the incoming task and its
response. System messages and synthetic summary markers do not count. Tool calls and
their results are never split.

## Configuring a node

In the helper step's panel, open **More options for this step → What it still knows →
When it gets work again**. New Subflow nodes start on **It goes on for the same topic**.

- **It starts from scratch** stores `sessionScope: "per-visit"`.
- **It goes on within the same run** stores `sessionScope: "per-run"`.
- **It goes on for the same topic** stores `sessionScope: "per-key"`. Leave **Name of
  the topic** empty when the calling Process should choose `sessionKey` on each handoff.

The equivalent JSON for the per-run mode is:

```json
{
  "type": "subflow",
  "properties": {
    "subflowId": "your-child-flow-id",
    "sessionScope": "per-run"
  }
}
```

For example, summarized per-run memory retaining at most four turns is:

```json
{
  "type": "subflow",
  "properties": {
    "subflowId": "your-child-flow-id",
    "sessionScope": "per-run",
    "sessionInputMode": "summary",
    "sessionTurnCap": 4
  }
}
```

Session preparation is serialized per effective identity. Per-key templates are
resolved from caller, run, and lane context before locking; equal effective keys reuse
one child while different keys remain isolated. If a registered child conversation is
missing or its transcript is corrupt, FLUJO initializes a fresh replacement and swaps
only that registry entry after initialization succeeds.

Every visit to this node within the same parent run resumes the same child
conversation.

For caller-addressed child chats, configure `"sessionScope": "per-key"` and leave
`sessionKey` absent. An incoming Process node then receives this additional
handoff-tool argument:

```json
{
  "task": "Apply the review notes to section 2",
  "sessionKey": "writer-main"
}
```

The first use of `writer-main` creates a saved child conversation. A later handoff with
the same key appends its `task` as a new user turn, restarts the child flow at its Start
node, and keeps the child's full prior transcript. A different key creates an independent
child conversation. Keys are 1–128 characters. They are opaque display handles: the runtime keeps the
resolved `sessionKey` separate from its encoded, composite `sessionIdentity`, which is
used only for durable correlation.

## Session visibility and filtering

Persisted keyed child conversations project optional `sessionKey` and internal
`sessionIdentity` fields into the v16 conversation-summary sidecar. Historical and
non-session conversations omit both fields and continue to render normally. Conversation
summaries expose only the resolved `sessionKey` (never the composite identity); the chat
conversation tree displays neither.

`GET /v1/chat/conversations` accepts `sessionKey=<key>` for an exact resolved-key
match. The filter is applied before cursor pagination and composes with title/content
search, origin, descendants, limit, and cursor parameters. Keys longer than 128
characters receive a `400` response. Because query parameters may be retained by a
browser or proxy, session keys must not contain secrets.

Subflow execution events record `sessionKey` and `sessionVisit` (`N`), though live child-job rows do not display them. `N` is the current 1-based
visit: a newly created session starts at visit 1, while a resumed session uses the
number of completed visits plus one. The registry increments its completed count only
when that visit reaches a terminal outcome.

## Worked example

Consider a `Produce ↔ Validate` loop: a Subflow node "Produce" generates an artifact
(e.g. a long video render script), hands off to a "Validate" Process node that checks
the result, and — on failure — hands back to "Produce" for another attempt.

- **First visit:** no prior session exists. A new child conversation is created and the
  full task is sent.
- **Second (and later) visits:** with `sessionScope: 'per-run'`, the same child
  conversation is resumed. The child already knows every file path,
  command, and prior decision from its own transcript, so the parent only needs to send
  the QC findings ("scene 3's audio is out of sync") rather than the entire task again.

The 2026-10-12 reference-flow acceptance
completed two real `Website_Promo_Video_Producer` delivery reruns with identical
verified media. The repeated researcher retained one child conversation, while the
fresh-child baseline created two. The reuse run used 313,854 fewer prompt tokens
(9.9%) in that one paired warm rerun. This is an observation, not a general savings
guarantee or a measurement of cold 900-frame recaptures.

Earlier notes reported roughly 700K prompt-token savings from avoided recaptures,
but no recoverable paired receipt supports that historical anecdote. The recorded
comparison above does not verify that value or its reported workload.

## Trade-offs and troubleshooting

- **Context growth:** a resumed child's transcript grows with every visit. Use summary input mode or a turn cap to bound retained context in long retry loops.
- **Concurrent lanes are NOT isolated under `per-run`:** if a Subflow node is invoked as
  multiple parallel lanes (e.g. a fan-out queue), all lanes under the same `per-run`
  node share **one** conversation and are serialized by the per-conversation execution
  lock. `per-run` scope is intended for a single retry loop. Use distinct `per-key`
  handles for parallel independent work; repeated uses of the same key are serialized.
- **How to spot reuse:** each subflow invocation lane now records `sessionIdentity` (the
  registry key it resolved to) and `resumedVisit` (`true` once a visit reused a prior
  conversation rather than creating a new one).
- **Starting fresh:** choose `per-visit` on the node to start a new child each time.
  Previously saved conversations remain available.

## Limitations

- **N2 — Session keys live only for the current logical parent run.** A later top-level
  user turn starts a new registry; this prevents accidental cross-run memory leakage.
- **N3 — `list_conversations` (MCP) has no session filter yet**, so resumed subflow
  sessions are not distinguishable from ordinary conversations through that tool.
  Tracked as a future phase of #363.
