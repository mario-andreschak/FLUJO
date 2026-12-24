# Many helpers: preparation, answers and durable folding

A step that calls helpers may hand over any number of jobs, of any size, and
gets every answer back whole. No number refuses a job or an answer. What keeps
the memory in hand instead:

- The history that all jobs share is kept once per visit. Each job adds only its
  own task (`SubflowLanePlan.task`); the messages of a helper are put together
  when it starts.
- Tasks, texts and files are prepared a few at a time in the shared waiting line
  (`src/utils/waitingLine.ts`); the others wait.
- Helpers work as many at once as the author or the AI chose (4 without a
  choice). Each one waits for a run place of its own and, when none becomes free,
  shares the place of the parent that waits for it, one helper at a time
  ([run places](flow-run-admission.md)).

A failed preparation keeps the pending handoff with all its tasks and starts no
helper. A saved visit continues with the same helpers and chats, however many
there are; helpers that finished are not started again.

## Fold and effect receipts

Successful parent messages, variable capture, last response, durable
presentation, stable message IDs, and a versioned fold receipt are staged and
published in one parent snapshot. The live transcript is updated only after
the snapshot succeeds or a durable read proves that it committed. A failure
after the snapshot write can be followed by a failed sidebar projection; it
must not cause a duplicate fold. If readback is unavailable, a runtime fence
blocks later error/checkpoint writes until they can reconcile the durable
receipt. Restart reads the actual persisted state.

The active visit remains attached while continuation is pending. Graph
advancement acknowledges the receipt in the same checkpoint as the next node
before that node starts. A restarted completed fold returns its saved action,
including when a stale success or failure arrives. Recovery retains separate
presentation and does not redispatch completed lanes.
Terminal completion acknowledges the visit only after sequence-sensitive
terminal events succeed. A late logging safety failure keeps the folded visit
pending in the error snapshot, allowing a safe retry to reuse the receipt.

Media promotion deduplicates source URIs, preserves requested reference order,
and reuses the promoted parent URI for aggregate and separate messages. The
resource index scopes effect keys by workspace, parent conversation, visit and
source/capture identity. A content/metadata fingerprint makes a reused key with
different data a conflict. Stable payload identities allow a retry to reconcile
a payload written before its index commit. Named captures retain older
immutable effect entries and their bytes after a later visit replaces the
name; they continue to consume resource quota. Receipts are removed when their
run resources are deleted, so they do not provide idempotency beyond that
resource lifecycle.

KV capture is a separate durable effect. A pending intent is checkpointed
before writing. An ambiguous result remains pending and blocks automatic
replay until reconciled; last-write-wins is **not** an exactly-once guarantee.
There is no transaction spanning the conversation snapshot, resource store
and KV store. Resource/capture events are notifications, not durable receipts.
