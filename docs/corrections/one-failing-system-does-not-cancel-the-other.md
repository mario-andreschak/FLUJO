# A failure on one system never cancels the same check on the other

`release-safety` runs on Linux and Windows. GitHub cancels the other system as
soon as one fails, unless told otherwise. When Linux failed, Windows was reported
as cancelled and nobody learned whether it had faults of its own: the full check
of 3.51.3 is an example (#1852).

Enforced by:
- `assertFullWorkflowContract` in `scripts/workflow-contract.mjs`
- `scripts/workflow-contract.test.mjs`
