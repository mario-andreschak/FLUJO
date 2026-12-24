# Writing archived model turns

Before every model call FLUJO archives what it sends. That never refuses or
drops a model call: writes take turns in the shared line
`model turn archive: writing` (`src/utils/waitingLine.ts`).

- **Places:** one per processor, at least four.
- **Room:** a quarter of the memory this process may use, at least 512 MiB.
  A write is expected to need four times its estimated size, a snapshot of the
  history twice. A write larger than the whole room goes as soon as it is alone.
- **Order:** oldest first. The wait ends when it is the write's turn or when the
  person stops the run; then no request is sent.
- The workspace gate comes before the line, so a write that waits for a running
  backup never holds a place.
- Media that turn out larger than estimated add to what their write uses. Only
  newcomers wait for that; the write itself always goes on.

The estimator counts strings, JSON escaping, object keys, array slots and
buffers, and leaves out environment, cancellation and secret fields with the
same policy as the sanitizer. Values nested deeper than 64 levels and proxies
or getters are still refused, because they cannot be written as they are.
Unowned Zod schemas cannot be measured beforehand and count as 256 MiB.

A temporary file that could not be closed stays on disk and is reported as
`MODEL_TURN_ARCHIVE_WRITE_CLEANUP`; it keeps no place in the line.

Tests: `__tests__/flow/modelTurnArchiveWriteBudget.test.ts`,
`__tests__/flow/archiveWriteQuarantineProcess.test.ts` and
`__tests__/flow/modelHandlerArchiveMemory.test.ts`.
