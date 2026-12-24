# Reading archived model turns

Looking at an archived model turn never answers "busy". Reads take turns in the
shared line `model turn archive: reading` (`src/utils/waitingLine.ts`): one per
processor, at least four. Whoever finds no free place waits until there is one
or until the reader closes the page.

- A read holds its place only while the answer is prepared. Once the bytes flow
  to the browser, a slow or paused browser holds up nobody.
- A read that builds the whole history in memory sets aside half of the line's
  room before it starts and may use all of it. The room is a quarter of the
  memory this process may use, at least 128 MiB.
- An archive that does not fit into that room as one JSON answer gets a 413 with
  `MODEL_TURN_ARCHIVE_READ_LIMIT`. FLUJO's own chat reads the same archive in
  pieces (`?format=chunks`), which has no size limit. The stored archive is
  never cut or changed.
- A descriptor that cannot be closed is logged. It keeps no place.

Each file is opened once, read-only, checked as a regular file and read from
that descriptor. Growth or shrinkage during the read fails that read.
Cancellation is checked before opening, between reads and around decompression.

Tests: `__tests__/flow/modelTurnArchiveReadBounds.test.ts`,
`__tests__/flow/modelTurnSnapshotResponse.test.ts` and
`__tests__/chat/modelTurnArchiveReadRoutes.test.ts`.
