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
inside the first-use journey; since December 25 they have a job for each screen, and since January 1, 2027 one for each
part of `e2e/browserParts.mjs`: split by the number of tests, one half took 7 minutes and the other 45, and the whole
check waited for it. The container smoke likewise has its own job beside `test`.

That one build is made on Node 24, but FLUJO promises Node 22 as well, and people build it on their own computer (the
installer script for Linux and macOS, an updated Git copy). So one job makes a second build on Node 22, on Ubuntu and
Windows, starts it and lets it answer one chat. It is the only other place that builds, and it waits for nothing.

The kept build stays for a week, so a failed job can run again days later.

Every check has a time limit of at most 45 minutes, about twice what the longest one takes now that the long ones run in parts. On January 1, 2027
a check on Windows stood still for more than an hour, and would have held up the whole run for three.

Enforced by:
- `sharedBuildAt` in `scripts/workflow-contract.mjs`
- `assertProductionQualificationJobs` in `scripts/workflow-contract.mjs`
- `assertBuildOnNode22Job` in `scripts/workflow-contract.mjs`
- `assertBrowserChecksJob` in `scripts/workflow-contract.mjs`
- `assertContainerSmoke` in `scripts/workflow-contract.mjs`
- `assertChecksEnd` in `scripts/workflow-contract.mjs`
- `scripts/workflow-contract.test.mjs`
- `scripts/required-check-workflow.test.mjs`
- `scripts/verification-contract.test.mjs`
