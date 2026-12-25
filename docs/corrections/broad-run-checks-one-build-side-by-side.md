# The broad run checks each production build in parallel jobs that unpack that one build, never one after another and never rebuilt

The Windows production build of `verify-full.yml` used to run its packed checks
one after another: the MCP artifact smoke on Node 22 and on Node 24, the npm
package acceptance, the operator runbook and the Antigravity consumer, about 30
minutes each. A full run took over 100 minutes. Now `production-build` keeps
its finished build, and each check has its own job on Ubuntu and Windows that
installs on the build's Node, unpacks the build of its own system and run, and
never builds again. Since December 24, 2026 the first-use journey, the feature
map steps, the scripted pilot and the chat burst take that build too instead of
making their own (about 35 minutes of machine time per run). The browser checks of `e2e/features` had grown to 25 minutes
inside the first-use journey; since December 25 they have a job for each screen. The container smoke likewise has its own job beside `test`.

Enforced by:
- `sharedBuildAt` in `scripts/workflow-contract.mjs`
- `assertProductionQualificationJobs` in `scripts/workflow-contract.mjs`
- `assertBrowserChecksJob` in `scripts/workflow-contract.mjs`
- `assertContainerSmoke` in `scripts/workflow-contract.mjs`
- `scripts/workflow-contract.test.mjs`
- `scripts/required-check-workflow.test.mjs`
- `scripts/verification-contract.test.mjs`
