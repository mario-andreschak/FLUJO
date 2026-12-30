# FLUJO ships the newest Node of its line soon after a security release of Node

From November 10 to December 30, 2026 the installers, the desktop app and the Docker image still brought the Node of
October, although two rounds of security releases had come out. Nothing said so. The nightly report now opens an issue.

Enforced by:
- `scripts/nightly-full-check/node-release.test.mjs`
- `planNodeRelease` in `scripts/nightly-full-check/node-release.mjs`
