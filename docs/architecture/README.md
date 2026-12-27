# Flujo Architecture

FLUJO is a Next.js App Router application for one person by default, with optional sign-in for several people and shared team workspaces. The React frontend calls workspace-aware HTTP handlers; backend services manage models, MCP connections, flow execution, schedules, and persistence. Local MCP servers use host processes or an approved container profile. Persistent state lives under the selected workspace's data directory.

## System Architecture

The request proxy enforces Host/Origin exposure rules for internal API surfaces. Protocol-public endpoints have explicit exceptions; these are not user authentication. An explicitly configured owner policy adds scoped API bearers, with independent checks at the proxy and workspace route boundary. [Browser sessions](../security/owner-browser-session-v1.md) provide login/logout and durable session revocation, while [first-owner pairing](../security/first-owner-pairing-v1.md) enrolls an owner through a private loopback capability. Anonymous localhost behavior remains the default when no policy is selected. Worker deployments use a separate bearer boundary. Handlers validate inputs and enter workspace context before accessing state. The [initial owner access contract](../security/owner-access-v1.md) records protocol exceptions and its historical bearer-only slice; [project status](../project-status.md) describes current capabilities and release limits.

## Backend Architecture

Backend modules live under `src/backend`. Flow execution runs through nodes and emits conversation events; model adapters translate provider requests, and MCP services own connection lifecycle and tool calls. File-backed storage uses atomic writes. AsyncLocalStorage carries the selected workspace so concurrent requests resolve their own paths and caches. See [workspaces](../features/workspaces.md), [MCP lifecycle](../engineering/design/mcp-lifecycle-hardening.md), and [API reference](../api-reference/README.md).

## Frontend Architecture

Routes live under `src/app`; reusable components, hooks, services, contexts, and localization live under `src/frontend`. Client services manage HTTP/streaming requests; components should surface loading, failed, and successful states distinctly. Shared contracts live under `src/shared`.

## Integration Architecture

Cloud model adapters send selected context to configured providers. MCP integrations may execute local code or call remote services. Tool approvals mediate requested actions, while process/network permissions remain the host operator's responsibility. See [Apps](../features/mcp/overview.md) and [project status](../project-status.md) for current behavior and release limits.

The [MCP container integration](../security/mcp-isolation-integration-v1.md)
wires approved isolated stdio profiles into the application's transports.
Protected host execution requires separate trusted-host consent; unconfigured
localhost installations retain legacy direct host execution. Installation/build
commands remain outside the container path. Source integration and controlled
Docker probes do not qualify an installed FLUJO artifact or shared/team deployment.

## Decision Records

- [Sending a message](./chat-sending.md): how a message is taken once, waits and
  reaches the agent; opening a chat and the one stream of a window.
- [Work goes on by itself](./goes-on-by-itself.md): what a run does after a restart, a
  crash or sleep, with a used-up plan and without a network, and when it asks first.
- [Files an AI changed can always come back](./earlier-files.md): where FLUJO keeps
  how files were before a call, what it cannot know, and how much of the disk it takes.
- [The setup of a chat](./chat-setup.md): who and what answers, how a change waits
  for the next answer, and the record every answer keeps.
- [Workspace trash](./workspace-trash.md): how deleting works at once, what stays
  usable, and how everything but chats comes back for 30 days.
- [Chat page state contract](./chat-page-state.md): shared page and server
  types, the single-window stream, pending changes, draft recovery and feature
  folder ownership.
- [Conversation list, live updates and trash](./conversation-list-index.md): how
  the chat list shows at once, how windows learn what changed, and how deleted
  chats can come back.
- [Finding what was said](./conversation-search.md): the index over all messages,
  the requests that use it, and what happens when it is missing or damaged.
- [Multi-user and teams plan](./multi-user-plan.md): opt-in accounts, the
  workspace as the unit of ownership, team workspaces, data layout, migration
  and the step order for #573, #574 and #575 (epic #212).
- [Multi-user contracts](./multi-user-contracts.md): account files, passwords,
  browser sessions, API tokens, access rules, route kinds and how each person's
  secrets are protected (#573).
- [Shared model-input and wire-preview contract](./model-input-contract.md):
  Debugger data contracts and backend compatibility type exports.
- [Shared debugger state view](./debugger-state-view.md):
  Consumer state, step and boundary views without backend execution capabilities.
- [Package flow identity and legacy references](./package-flow-identity.md):
  Complete flow identities, ledger ownership and safe compatibility for installs.
- [Execution and MCP ownership contracts](./execution-module-boundaries.md):
  Existing lifecycle/authority/persistence/dispatch owners, import direction,
  exact legacy dependencies, and behavior-preserving extraction gates (#571).
- [Persona run context contract](./persona-run-contract.md):
  Attributed instruction/snapshot decisions, caller ownership and ordered
  source-regression traces for incremental execution simplification (#571).
- [When a person has to say yes](./approval-levels.md): the three levels, the one
  decision for every AI, what "Always allow here" keeps and what it is not.
- [Human step node](./human-step-node.md): a flow step that waits for a
  person's approval, typed answers or edit, bound to a digest of what they saw,
  saved across restarts and ended by a deadline (#1095).
- [Single-gate tool approval proposal](./tool-approval-single-gate-proposal.md):
  Proposed conversation-scoped approval contract, workflow evidence, state and API
  requirements, verification matrix, and required stakeholder sign-off for issue #469.
- [Memory ranking and notes that say the same](./memory-ranking-dedup-decision.md):
  When a new note is added to a stored one (same words only), what was measured
  in seven languages, the 90-day recency half-life, the rollback switch, and
  privacy-gated tuning rules for issues #467 and #2032.
- [Enduring-agent foundation contracts](./enduring-agent-foundation-contracts.md):
  Phase 0 domain ownership, immutable revision, Persona lease/fencing, memory
  trust, Flow tool-authority, compatibility, workspace, privacy, and threat-model
  contracts for issue #415.
- [Persona runtime retention policy](./persona-runtime-retention.md):
  Final mailbox, activity, dispatch, and lease-history windows and rank caps,
  compaction/deletion boundaries, and default-off rollout contract for issue #479.
- [FlowSpec node-type inclusion policy](./flowspec-node-inclusion-policy.md): which
  ReactFlow node types belong in the FlowSpec authoring contract, why, and the
  checklist for classifying future node types (issue #380).
- [A FLUJO at rest does nothing](./quiet-at-rest.md): how pages learn what
  changed without asking, and what regular checks may read.
- [Static node re-entry semantics](./static-node-reentry-semantics.md): the
  append-by-default and per-run `injectOnce` contract (issue #381).
