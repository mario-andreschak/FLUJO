# A failed archive write only delays the archive: the next fold adds every folded message from where the archive last reached

A fold goes on when its archive write fails. It used to keep the old archive
but move the boundary, so the next fold archived only its own messages and
the ones in between were never stored, while the checkpoint said every
folded message was in the archive (#1877). The checkpoint now records
`archivedThroughId` and says so when the archive is behind.

Enforced by:
- `archiveReachesBoundary` in `src/backend/execution/flow/context/checkpoint.ts`
- `__tests__/model/turnContext.test.ts`
