# Engineering records

These pages keep implementation contracts, release evidence, qualification notes, and design history out of the everyday guides. Start with [the developer reference](../api-reference/README.md) when you need to use FLUJO from another program. Start with [the architecture guide](../architecture/README.md) when you need to change FLUJO.

## Current engineering entry points

- [Release status and evidence](release-status-and-evidence.md)
- [Machines design](fleet-design.md)
- [API routes](../api-reference/routes.md)
- [Architecture](../architecture/README.md)
- [Operations](../operations/operator-runbook.md)
- [Security](../security/vulnerability-response.md)
- [Performance](../performance/chat-burst-load-test.md)

## Design records

- [What the Agent Builder can make](design/flowspec-ui-coverage.md)
- [Invitation links](design/magic-links.md)
- [App lifecycle and restart behavior](design/mcp-lifecycle-hardening.md)
- [MCP Tasks, current design](design/mcp-tasks-2026.md)
- [MCP Tasks, original contract](design/mcp-tasks.md)
- [Owner model step transport](design/owner-model-step-transport.md)
- [Scheduled occurrences](design/scheduled-occurrences.md)

## Runtime contracts

- [Factory wave observatory](contracts/factory-wave-observatory.md)
- [Persistent key and value store](contracts/persistent-kv-store.md)
- [Usage data contract](contracts/statistics.md)
- [Worker schedule recovery](contracts/worker-local-schedule-recovery.md)

## Qualification

- [Node.js checks in CI](qualification/ci-node-runtime-verification.md)
- [CodeQL filesystem triage](qualification/codeql-filesystem-triage.md)
- [Native Codex qualification](qualification/native-codex-qualification.md)
- [Native source composition](qualification/native-source-composition.md)
- [Windows filesystem identity](qualification/windows-filesystem-identity.md)
- [Windows native runtime profile](qualification/windows-native-runtime-profile.md)

## Evidence

- [MCP Apps compliance, 2026-01-26](acceptance/mcp-apps-compliance-2026-01-26.md)
- [MCP conformance, 2026-10-12](acceptance/mcp-conformance-1093-2026-10-12.md)
- [MCP feature acceptance](acceptance/mcp-feature-acceptance.md)
- MCP scoreboards: [code mode](acceptance/mcp-scoreboard/code-mode.md), [deferred tools](acceptance/mcp-scoreboard/deferred-tools.md), [elicitation](acceptance/mcp-scoreboard/elicitation.md), [MCP Apps](acceptance/mcp-scoreboard/mcp-apps.md), [push events](acceptance/mcp-scoreboard/push-events.md), [skills](acceptance/mcp-scoreboard/skills.md), [stateless transport](acceptance/mcp-scoreboard/stateless-spec.md), and [tasks](acceptance/mcp-scoreboard/tasks.md)
