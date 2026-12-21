# `test-related` skips opt-in and platform-gated suites when their prerequisites are unset

When a branch changes a file imported by an opt-in acceptance, endurance,
performance, live-qualification or platform-only Jest suite (such as
`__tests__/enduringAgents/goalEnduranceAcceptance.test.ts` on #1753), that
suite skips all of its cases when its environment variables are unset. Passing
it explicitly to `scripts/run-local-jest.cjs` then trips the zero-assertion
guard and turns a green branch red. `scripts/test-related.mjs` omits suites
listed in `OPT_IN_JEST_SUITES` while their prerequisites are inactive, includes
them when active, and leaves `scripts/run-local-jest.cjs` strict for every
other selection.

Enforced by:
- `scripts/test-related.test.mjs`
- `partitionRunnableJestTests` in `scripts/test-related.mjs`
