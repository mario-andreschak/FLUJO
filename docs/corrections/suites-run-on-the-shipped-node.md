# The test suites run on the Node that FLUJO ships, and the full check also runs them on the oldest Node it promises

Since 3.52.4 people get Node 24.24.0 with FLUJO, while every suite still ran on
Node 22. A call that stood still for ever on the newer Node, and with it all of
FLUJO, was found only because somebody ran the suites there by hand
(`clearing-memory-asks-the-collector.md`). So `test-part` and
`test-isolated-part` run on the shipped Node, for every pull request and on
main, the nightly suites on Windows do too, and `tests-on-node-22` in the full
check runs the same suites on the oldest Node that `package.json` promises. A
release needs both.

Enforced by:
- `assertTestsOnNode22Job` in `scripts/workflow-contract.mjs`
- `assertNodeRuntimeWorkflowContract` in `scripts/workflow-contract.mjs`
- `scripts/workflow-contract.test.mjs`
