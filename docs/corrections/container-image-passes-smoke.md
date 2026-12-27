# The container image is built and passes the container smoke (Node, health, first chat, voice check, hard stop) on every main-target change and before release

A container change used to wait for someone to build the image and try it on a
cloud machine with a real Claude token (#1408). The smoke does that with local
stand-ins on 1 CPU and 2 GB, so the check never needs a person or an account.

The plain container of the smoke gets the empty folders `docker-compose.yml` mounts. A folder that Docker mounts cannot be
removed or renamed, and a first start that tried to do so waited for ever while every container without volumes was fine.

Enforced by:
- `assertContainerSmoke` in `scripts/workflow-contract.mjs`
- `scripts/workflow-contract.test.mjs`
- `scripts/smoke-container-image.test.mjs`
- `scripts/container-smoke/stand-ins.test.mjs`
