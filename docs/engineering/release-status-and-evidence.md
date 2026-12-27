# Project status and release channels

This page describes capability maturity and release limits. A package version or a passing source check does not establish acceptance of a published artifact.

| Capability | Status | Evidence and limits |
| --- | --- | --- |
| Model connections, interactive chat, visual agents | Available | Credentials, quotas, model compatibility, and tools remain external dependencies |
| Natural-language flow generation | Available | Generated flows require review and validation before use |
| MCP tools/resources/prompts/Apps | Available | Local servers execute on the host; remote servers receive request data |
| Workspaces and portable workers | Available | Private and team workspaces have different access rules; snapshots can contain credentials |
| Automations (list, day, map) | Available | Server must be running; failures and approvals may need owner attention; the day shows what is planned, the last runs what really ran |
| Agents with memory and their own goals | Available | They can work on their own, wait for questions or approvals, and recover safe saved work after a restart; review important results |
| Meetings | Available | What comes out is a discussion, not checked work; no long real-model runs are recorded |
| Several people and team workspaces | Available after an administrator turns on sign-in | People have private workspaces; team workspaces use owner, member and viewer roles; the full browser qualification checks isolation and concurrent editing |
| Conversation-scoped MCP Skills and generated apps | Available when configured | The connected app and its settings determine which tools are available |

The development source contains an [owner API bearer policy](../security/owner-access-v1.md), [browser login/session/logout](../security/owner-browser-session-v1.md), and [first-owner pairing](../security/first-owner-pairing-v1.md). Pairing requires a configured literal loopback origin and a private local capability. An administrator can turn on sign-in for several people; private workspaces are isolated and team workspace roles control shared access. Unconfigured legacy localhost access remains anonymous, Network/Public startup requires an active owner policy, and worker startup retains its separate bearer requirement.

The app's stdio transports call the [MCP container integration](../security/mcp-isolation-integration-v1.md) for approved isolated profiles. Protected host launches require separate trusted-host consent; legacy unconfigured localhost installations retain direct host execution. The container path requires a preinstalled immutable image and a trusted local Linux Docker daemon, and fails closed without host fallback. Protected profiles refuse in-app source installation/build; native compatibility installers run on the host with a scoped environment. Host servers retain the owner's host privileges. The [execution profile support matrix](../security/mcp-execution-profiles.md) identifies tested source behavior and unsupported platform/install modes. Complete transport and service coverage, installed-client migration and independent security acceptance remain separate release requirements; these source integrations do not establish complete release acceptance by themselves.

## Release identity

The package version identifies a published release only when installed from that release. A source checkout on `main` can be ahead of the latest tag while retaining its package version. Record `git rev-parse HEAD` and `git status --short` when reporting source-build problems. Include install method, operating system, and relevant error; omit credentials and private prompts.

The npm package uses versioned releases. Windows bootstrappers built from the current source pin the release tag and commit; earlier published installers can still follow moving `main`. Shell/source installs use the development branch unless explicitly configured otherwise. Stable detached installs upgrade through a newer versioned installer, while clean development checkouts support fast-forward updates. Read the release notes before upgrading and back up workspace data before changing versions.

## Validation and acceptance

During development, use local typecheck and lint, plus a non-container application
build before committing. Full CI, security scanners, broader regression suites
and installed-artifact acceptance belong to release preflight or an explicit
owner request. Inspect current workflow activation and merge enforcement using
the [verification guide](../engineering-verification.md).

Release acceptance must bind results to an exact source revision and distributed
artifact. It must cover the declared operating systems and installation methods,
security boundaries, recovery and rollback, human operation and any required
elapsed live-provider checks. Source fixtures and short simulations do not
establish weeks of unattended reliability or every network and public deployment profile.

Keep run records and operator ledgers outside the public repository. Historical
regression checks read their fixed inputs from Git history; the default
`scripts/validate-scorecard.mjs` command checks that historical baseline and
cannot qualify a current release. Its schema and all acceptance assertions remain
maintained under `scripts/`. Pass a current external ledger when assessing a new
candidate.

The maintained [scorecard foundation contract](../quality/scorecard-foundation.md)
defines the nine dimensions, three deployment profiles and numeric targets for
future measurements under the fully automated development policy. Its checker
can initialize a clean-source external evidence collection without inventing
distribution identities, measured passes or independent grades. Foundation
development checks do not replace release acceptance or external reassessment.
The [scorecard status](../quality/scorecard-status.md) page lists, per row, what is
delivered, what is still missing and which issue owns it.

Open issues are tracked in [GitHub](https://github.com/mario-andreschak/FLUJO/issues).
Release notes belong in [CHANGELOG.md](../../CHANGELOG.md), including migration
requirements, known regressions and experimental limits.
