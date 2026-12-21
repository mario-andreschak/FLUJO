# The first prohibition or permission of a long chat is never crowded out of the standing rules by later instructions

Standing rules were kept newest first within their share, so in a chat with
many rule-like messages the original "never" dropped out (#1877). The
earliest rules that forbid or allow something now keep up to half of the
share and the newest rules the rest; a rule said again counts once.

Enforced by:
- `standingRulesWithin` in `src/backend/execution/flow/context/checkpoint.ts`
- `prohibitsOrPermits` in `src/backend/execution/flow/compaction/standingInstructions.ts`
- `__tests__/model/turnContext.test.ts`
