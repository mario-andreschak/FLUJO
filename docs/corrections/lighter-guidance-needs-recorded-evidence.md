# A model gets lighter FLUJO guidance only by the person's choice or by a recorded measuring round for its family and route, never by a guess from its name, size or a benchmark

The lines FLUJO adds for small models (#1190, #1191) came from real failures on
claude-haiku-5.5 and gpt-6-luna. Taking them away from a model nobody measured
risks those failures again. `resolveModelGuidance` decides the level in one
place; small, local and unknown models keep Full, and a row in
`guidanceEvidence.ts` names the date, commit and numbers of the round behind it
and must meet the decision rule.

Enforced by:
- `__tests__/model/modelGuidance.test.ts`
- `__tests__/model/guidanceEvidence.test.ts`
- `__tests__/architecture/guidanceResolvedInOnePlace.test.ts`
- `resolveModelGuidance` in `src/shared/types/model/guidance.ts`
