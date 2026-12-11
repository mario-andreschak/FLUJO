# A measured cost comes only from a labelled source, and an unknown cost is never 0

Before/after measurements for #1701 compare score and cost. Run usage events always
carried `costUsd: 0`, and comparisons kept one token total, so a model that reported
nothing looked free. A comparison now labels each call's money figure as
`provider-reported` (OpenRouter's own bill), `sdk-estimate` (the Claude Agent SDK),
`subscription`, `local` (0) or `unknown`, keeps cache tokens apart, counts calls
without usage, and gives a cost per passed run only when every call had a dollar
figure. A shorter text that breaks the prompt cache shows up in `cacheRead`, not as a
saving.

Enforced by:
- `__tests__/harness/comparisonUsage.test.ts`
- `callCost` in `src/backend/services/harness/comparisonTools.ts`
- `costPerPassed` in `src/backend/services/harness/comparisonTools.ts`
