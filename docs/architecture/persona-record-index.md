# Persona record indexes

Persona memory, mailbox, Activity, work-item, and lease-history collections have
an index for each Persona. It is derived data; the records in
`db/<collection>/<personaId>/<recordId>.json` remain the source of truth. In
`db/indexes/<collection>/` lie

- `<personaId>.json`, the index, and `<personaId>.generation.json` beside it;
- `<personaId>.records.json`, a copy of the records themselves, as soon as many
  of them were read at once (see "The first look after a start").

A Persona that has nothing in a collection has none of these files. They go with
the folder of its records when the Persona is deleted. Up to version 3.51 one
index held all Personas (`db/<collection>.index.json`). The first use of an index in
a newer version takes it apart, and everybody waits for that, so nothing is saved
beside it. Most entries are taken over as they are. The records of forgotten notes are
opened, because their old entries do not say whether a note went into another one. The old
entries of Activities say too little altogether, so these indexes are made again from
every Activity record. An agent with much finished work pays for this once. When that file is there again although there are
indexes for each Persona, somebody went back to an older version in between. Then
everything in `db/indexes/<collection>/` is removed and made again from the records.

## Ownership

Workspace-global scan elimination belongs to epic #448 lane 1 (scaling and
indexing), following #449's sidecar precedent. Retention and compaction remain
owned by #453 and consume the bounded indexed APIs without changing their
logical storage-statistics contract. Issue #480 records this decision.

## Contract

Every current sidecar is a `PersonaRecordIndex` with:

- `recordKind: "PersonaRecordIndex"` and the current `schemaVersion`;
- the exact collection name;
- monotonically advancing `revision` and matching `sourceRevision`;
- `sourceCount`, deterministic `generatedAt` (the maximum entry `updatedAt`, or
  zero for an empty collection), and entries sorted by record ID;
- unique, runtime-validated entries. Memory and mailbox statuses are checked against
  their domain status sets. Lease-history entries map `renewedAt` to the common
  `updatedAt` index field.

A validated empty index is valid and is not confused with a missing sidecar.

## Freshness and recovery

Each index has a small generation file. An indexed mutation is serialized per
workspace, collection and Persona:

1. persist the next generation with `dirty: true`;
2. atomically save or delete the source record;
3. atomically replace the index at the same generation;
4. clear the dirty marker.

A missing, corrupt, future-version, count-mismatched, revision-mismatched, duplicate,
unsorted, or dirty index is rebuilt from the source collection on the next read.
This protocol deliberately makes interrupted writes self-healing instead of allowing
a committed record to remain silently absent from indexed reads.

Workspaces with records but no index or generation files rebuild transparently on
first read. Version 1 of the index record has an explicit `PersonaRecordIndex`
migration for tooling and fixtures.

A read or a save for one Persona opens the index of that Persona only. What
another Persona has, damaged or not, can neither slow it down nor block it.

## The first look after a start

An agent can have thousands of notes, each in a file of its own. When more of
them are needed than are read at once, `utils/storage/personaCopies.ts` answers
from the one file with the copies. A copy counts only while its record has the
same time and size, so a changed record is read itself, and nothing has to be done
when a record is saved. The next such look brings the file up to date. Deleting a
record removes the file. The copies are only a help: when they cannot be written, they
are dropped, and the next look tries it again.

## Finished work

`dispatchIndex.ts` keeps for each dispatch what never changes and whether it is
still open: whose it is, which chats it belongs to, and what it maintains. It is an
index like those of [the other lists](./quiet-at-rest.md). The work that comes next,
the upkeep and the page of an agent open only the dispatches that concern them.

Persona gallery projections use the memory, mailbox, Activity, and work-item
indexes of the Personas on the requested page, and open only the record of what a Persona does
right now. Its entries of Activities say what a list and its filters need (what kind of work it was, how it
ended, which chat and which task it belongs to), so older ones are completed once from their records.

The page of an agent asks for the parts it shows: `GET /v1/personas/{id}/page` for its state and its tasks,
`/notes` for its memory and `/history` for its chats and what it did. Filters and counts are answered from the
indexes, and only the records of the shown entries are opened, so an agent with 10,000 finished works opens as fast
as a new one. A search for words reads every note: the index does not hold their text. A note whose record cannot be
read is left out, also of the count, and the next one takes its place.

Role versions, behavior bindings and app grants are global collections;
a small index of owners ([quiet at rest](./quiet-at-rest.md)) names the bindings
and grants of the Personas on the page, so only those are read.

## Performance tests

Large wall-clock benchmarks are opt-in:

```powershell
$env:FLUJO_PERF_TESTS = '1'
npm test -- __tests__/enduringAgents/memoryScanPerf.test.ts
```

Absolute latency is not a default CI gate because shared runners and filesystem
caches vary substantially. Default acceptance coverage uses deterministic file-read
sets, entry counts, and scale-invariance assertions; opt-in runs may additionally
record p95 latency and machine/filesystem context.
