# A test stage that runs in parts is only green when its parts add up to the whole

CI runs the main suite on four machines and the process suites on three. The
checks named `test` and `test-isolated` join the results. They fail when a part
failed or is missing, when a suite ran twice or nowhere, and when a critical
suite did not run and pass. The critical suites are `requiredSuites` in
`test-baseline.json`; `scripts/verify-local.mjs` runs the same list.

Enforced by:
- `scripts/test-parts.test.mjs`
- `scripts/required-check-workflow.test.mjs`
- `assertTestParts` in `scripts/test-parts-contract.mjs`
- `joinParts` in `scripts/test-parts.cjs`
