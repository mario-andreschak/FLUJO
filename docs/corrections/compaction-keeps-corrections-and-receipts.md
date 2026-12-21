# A context summary never lets a model alone decide which user corrections or prohibitions survive, and never drops the exact receipt of an action that already ran

Enforced by:
- `classifyStandingInstruction` in `src/backend/execution/flow/compaction/standingInstructions.ts`
- `executionReceiptBlock` in `src/backend/execution/flow/handlers/summarizingCompaction.ts`
- `__tests__/model/compactionFidelity.test.ts`
- `ruleCandidates` in `src/backend/execution/flow/context/turns.ts`
- `__tests__/model/turnContext.test.ts`
