# Memory ranking golden set

`golden-v1.json` and `note-pairs-v1.json` are synthetic,
privacy-safe fixtures for the memory ranking A/B evaluator. They must never contain copied
workspace or production memory text.

All timestamps are fixed Unix milliseconds. Cases use explicit IDs as their
oracle; snapshots are not the source of truth. A fixture change requires review
of ranking intent, duplicate labels, survivor IDs, and a version bump whenever
existing metric meaning changes.

Metrics are defined as follows:

- Recall hit rate: query cases with at least one relevant ID in top-K, divided
  by all query cases.
- Recall@K: relevant IDs retrieved divided by relevant IDs expected.
- Mean reciprocal rank (MRR): the average reciprocal position of the first
  relevant result, with misses contributing zero.
- Ranking accuracy: ordering cases whose returned top-N prefix exactly equals
  `expectedOrder`, divided by ordering cases.
- Duplicate merge precision: true positives divided by predicted positives. A
  positive is only true when the duplicate label and any expected survivor both
  match.
- Duplicate recall: true positives divided by golden duplicate cases.

A zero denominator is represented as `null`, with raw numerator and
denominator retained. Ranking uses the production tie-break order: score
descending, `updatedAt` descending, then ID ascending.

Neither fixture may call a model, a network, or workspace storage. Variants are
explicit experiment inputs and are not persisted workspace settings.

`note-pairs-v1.json` holds pairs of a confirmed note and a new one, by language and
by how the two relate. Pairs under `same` must be joined, pairs under `reworded`
may be, all others must stay apart. Add a pair here before you change what counts
as the same note (`memoryStatementKey`):

```sh
npm run test:memory-experiment -- --fixture=__tests__/fixtures/memory-ranking/note-pairs-v1.json
```

Run the baseline:

```sh
npm run test:memory-experiment
npm run test:memory-experiment -- --json=memory-experiment-results.json
```

How long a search takes with 50,000 notes: `npm run test:memory-recall-benchmark`.

A strict partial variant file has this shape:

```json
{
  "id": "shorter-recency",
  "ranking": { "recencyHalfLifeDays": 45 },
  "dedup": { "enabled": false }
}
```

Pass one or more files with repeated `--variant=path/to/variant.json`. Unknown
keys, non-finite numbers, unsafe ranges, and duplicate variant IDs are rejected.
Partial values are merged onto the checked-in production defaults, and results
record the complete effective settings.
