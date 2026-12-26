# How fast an agent finds a note

```sh
npm run test:memory-recall-benchmark
```

The command stores 50,000 notes for one agent with memory, asks a question that has other forms of the words of
exactly one of them, and measures 20 searches through the production path (`searchPersonaMemory`): loading the notes
through their index, comparing words and their forms, ranking. It fails when the note is not found or when the p95 of
the 20 searches (nearest rank) is 150 ms or more. Storing the notes and the first search, which reads them from the disk,
are not measured.

The `persona-memory-recall-benchmark` GitHub Actions workflow runs it weekly and on demand and keeps the numbers as an
artifact for 30 days. Ordinary test runs skip it, because a busy computer says nothing about FLUJO.

Which notes are found, and in which order, is checked by `__tests__/enduringAgents/memorySearch.test.ts` and by the golden set
in `__tests__/fixtures/memory-ranking/` (`npm run test:memory-experiment`).
