# HTTP route inventory

Generated from the App Router source by `node scripts/generate-api-inventory.mjs`. Do not edit this table by hand.

This inventory lists explicit handler exports, not a public stability guarantee or complete request schema. Next.js may supply implicit HEAD/OPTIONS behavior. Internal administration routes can execute code or disclose secrets; obey their workspace, unlock, exposure, and worker-auth requirements. See the [integration guide](README.md) and the curated in-app `/docs` reference.

Routes FLUJO itself no longer needs stay for the programs that call them. "Use instead" names what does their work today; it comes from the `@deprecated` comment on the handler.

| Path | Explicit methods | Handler | Use instead |
| --- | --- | --- | --- |
| `/.well-known/agent-card.json` | GET | [source](../../src/app/.well-known/agent-card.json/route.ts) | |
| `/api/a2a/peers` | GET, POST | [source](../../src/app/api/a2a/peers/route.ts) | |
| `/api/a2a/peers/{peerId}` | DELETE, GET, PATCH | [source](../../src/app/api/a2a/peers/[peerId]/route.ts) | |
| `/api/a2a/peers/{peerId}/invoke` | POST | [source](../../src/app/api/a2a/peers/[peerId]/invoke/route.ts) | |
| `/api/accounts/automations` | GET, POST | [source](../../src/app/api/accounts/automations/route.ts) | |
| `/api/accounts/devices` | DELETE, GET | [source](../../src/app/api/accounts/devices/route.ts) | |
| `/api/accounts/mode` | POST | [source](../../src/app/api/accounts/mode/route.ts) | |
| `/api/accounts/news` | DELETE, GET | [source](../../src/app/api/accounts/news/route.ts) | |
| `/api/accounts/session` | DELETE, GET, PATCH, POST | [source](../../src/app/api/accounts/session/route.ts) | |
| `/api/accounts/teams` | DELETE, GET, PATCH, POST | [source](../../src/app/api/accounts/teams/route.ts) | |
| `/api/accounts/tokens` | DELETE, GET, POST | [source](../../src/app/api/accounts/tokens/route.ts) | |
| `/api/accounts/users` | DELETE, GET, PATCH, POST, PUT | [source](../../src/app/api/accounts/users/route.ts) | |
| `/api/agent-capacity` | GET, PATCH | [source](../../src/app/api/agent-capacity/route.ts) | |
| `/api/agent-permissions` | GET, PUT | [source](../../src/app/api/agent-permissions/route.ts) | |
| `/api/approvals` | GET | [source](../../src/app/api/approvals/route.ts) | |
| `/api/approvals/{id}` | POST | [source](../../src/app/api/approvals/[id]/route.ts) | |
| `/api/automation-map` | GET | [source](../../src/app/api/automation-map/route.ts) | |
| `/api/avatar/connections` | GET | [source](../../src/app/api/avatar/connections/route.ts) | |
| `/api/avatar/local-speech` | GET, POST | [source](../../src/app/api/avatar/local-speech/route.ts) | |
| `/api/avatar/remote/availability` | GET | [source](../../src/app/api/avatar/remote/availability/route.ts) | |
| `/api/avatar/remote/{voiceAction}` | POST | [source](../../src/app/api/avatar/remote/[voiceAction]/route.ts) | |
| `/api/avatar/voice` | GET, PUT | [source](../../src/app/api/avatar/voice/route.ts) | |
| `/api/avatar/work-model` | POST | [source](../../src/app/api/avatar/work-model/route.ts) | |
| `/api/avatar/world` | GET | [source](../../src/app/api/avatar/world/route.ts) | |
| `/api/avatar/{voiceAction}` | POST | [source](../../src/app/api/avatar/[voiceAction]/route.ts) | |
| `/api/backup` | POST | [source](../../src/app/api/backup/route.ts) | |
| `/api/backups` | GET, POST | [source](../../src/app/api/backups/route.ts) | |
| `/api/backups/{backupId}` | DELETE, POST | [source](../../src/app/api/backups/[backupId]/route.ts) | |
| `/api/backups/{backupId}/file` | GET | [source](../../src/app/api/backups/[backupId]/file/route.ts) | |
| `/api/browse` | GET | [source](../../src/app/api/browse/route.ts) | |
| `/api/bugs/enhance` | POST | [source](../../src/app/api/bugs/enhance/route.ts) | |
| `/api/chat-imports` | GET, POST | [source](../../src/app/api/chat-imports/route.ts) | |
| `/api/chat-imports/here` | DELETE, GET, POST | [source](../../src/app/api/chat-imports/here/route.ts) | |
| `/api/chat-imports/{importId}` | DELETE | [source](../../src/app/api/chat-imports/[importId]/route.ts) | |
| `/api/chat/attachments` | GET, POST | [source](../../src/app/api/chat/attachments/route.ts) | |
| `/api/chat/attachments/{id}` | GET, PUT | [source](../../src/app/api/chat/attachments/[id]/route.ts) | |
| `/api/cloud/instance` | GET | [source](../../src/app/api/cloud/instance/route.ts) | |
| `/api/credential-migration` | GET, POST | [source](../../src/app/api/credential-migration/route.ts) | |
| `/api/credential-transfer` | POST | [source](../../src/app/api/credential-transfer/route.ts) | |
| `/api/credential-transfer/restore` | POST | [source](../../src/app/api/credential-transfer/restore/route.ts) | |
| `/api/cwd` | GET | [source](../../src/app/api/cwd/route.ts) | |
| `/api/dashboard` | GET, PATCH | [source](../../src/app/api/dashboard/route.ts) | |
| `/api/data-folder` | GET, POST | [source](../../src/app/api/data-folder/route.ts) | |
| `/api/deletions` | GET, POST | [source](../../src/app/api/deletions/route.ts) | |
| `/api/deletions/{id}/undo` | POST | [source](../../src/app/api/deletions/[id]/undo/route.ts) | |
| `/api/diagnostics/report` | GET | [source](../../src/app/api/diagnostics/report/route.ts) | |
| `/api/edit-locks` | DELETE, GET, POST | [source](../../src/app/api/edit-locks/route.ts) | |
| `/api/encryption/secure` | GET, POST | [source](../../src/app/api/encryption/secure/route.ts) | |
| `/api/encryption/system-key` | POST | [source](../../src/app/api/encryption/system-key/route.ts) | |
| `/api/env` | GET, POST | [source](../../src/app/api/env/route.ts) | |
| `/api/env/places` | GET, PUT | [source](../../src/app/api/env/places/route.ts) | |
| `/api/factory-observatory` | GET | [source](../../src/app/api/factory-observatory/route.ts) | |
| `/api/factory-observatory/fleets` | GET, POST, PUT | [source](../../src/app/api/factory-observatory/fleets/route.ts) | |
| `/api/fleet` | GET | [source](../../src/app/api/fleet/route.ts) | |
| `/api/fleet/accounts` | GET, POST | [source](../../src/app/api/fleet/accounts/route.ts) | |
| `/api/fleet/accounts/modal-profile` | GET, POST | [source](../../src/app/api/fleet/accounts/modal-profile/route.ts) | |
| `/api/fleet/accounts/{accountId}` | DELETE | [source](../../src/app/api/fleet/accounts/[accountId]/route.ts) | |
| `/api/fleet/accounts/{accountId}/check` | POST | [source](../../src/app/api/fleet/accounts/[accountId]/check/route.ts) | |
| `/api/fleet/changes` | GET | [source](../../src/app/api/fleet/changes/route.ts) | |
| `/api/fleet/changes/{changeId}` | GET, POST | [source](../../src/app/api/fleet/changes/[changeId]/route.ts) | |
| `/api/fleet/copyable-settings` | GET | [source](../../src/app/api/fleet/copyable-settings/route.ts) | |
| `/api/fleet/directory` | GET | [source](../../src/app/api/fleet/directory/route.ts) | |
| `/api/fleet/events` | GET | [source](../../src/app/api/fleet/events/route.ts) | |
| `/api/fleet/introductions` | GET, PATCH | [source](../../src/app/api/fleet/introductions/route.ts) | |
| `/api/fleet/introductions/accept` | POST | [source](../../src/app/api/fleet/introductions/accept/route.ts) | |
| `/api/fleet/introductions/forget` | POST | [source](../../src/app/api/fleet/introductions/forget/route.ts) | |
| `/api/fleet/introductions/invite` | POST | [source](../../src/app/api/fleet/introductions/invite/route.ts) | |
| `/api/fleet/invites` | POST | [source](../../src/app/api/fleet/invites/route.ts) | |
| `/api/fleet/linked` | GET | [source](../../src/app/api/fleet/linked/route.ts) | |
| `/api/fleet/links` | GET, POST | [source](../../src/app/api/fleet/links/route.ts) | |
| `/api/fleet/links/deleted` | GET | [source](../../src/app/api/fleet/links/deleted/route.ts) | |
| `/api/fleet/links/deleted/{machineId}` | DELETE, POST | [source](../../src/app/api/fleet/links/deleted/[machineId]/route.ts) | |
| `/api/fleet/links/preview` | POST | [source](../../src/app/api/fleet/links/preview/route.ts) | |
| `/api/fleet/links/{machineId}` | DELETE, PATCH | [source](../../src/app/api/fleet/links/[machineId]/route.ts) | |
| `/api/fleet/local/describe` | GET | [source](../../src/app/api/fleet/local/describe/route.ts) | |
| `/api/fleet/logins/codex` | POST | [source](../../src/app/api/fleet/logins/codex/route.ts) | |
| `/api/fleet/machines` | DELETE, GET, POST | [source](../../src/app/api/fleet/machines/route.ts) | |
| `/api/fleet/machines/actions` | POST | [source](../../src/app/api/fleet/machines/actions/route.ts) | |
| `/api/fleet/machines/copy` | POST | [source](../../src/app/api/fleet/machines/copy/route.ts) | |
| `/api/fleet/machines/{machineId}/actions` | DELETE, POST | [source](../../src/app/api/fleet/machines/[machineId]/actions/route.ts) | |
| `/api/fleet/machines/{machineId}/ask` | POST | [source](../../src/app/api/fleet/machines/[machineId]/ask/route.ts) | |
| `/api/fleet/machines/{machineId}/copy` | POST | [source](../../src/app/api/fleet/machines/[machineId]/copy/route.ts) | |
| `/api/fleet/machines/{machineId}/in-step` | GET, PATCH | [source](../../src/app/api/fleet/machines/[machineId]/in-step/route.ts) | |
| `/api/fleet/machines/{machineId}/mcp/{server}` | DELETE, GET, POST | [source](../../src/app/api/fleet/machines/[machineId]/mcp/[server]/route.ts) | |
| `/api/fleet/machines/{machineId}/open` | POST | [source](../../src/app/api/fleet/machines/[machineId]/open/route.ts) | |
| `/api/fleet/machines/{machineId}/remove` | POST | [source](../../src/app/api/fleet/machines/[machineId]/remove/route.ts) | |
| `/api/fleet/machines/{machineId}/resources` | GET | [source](../../src/app/api/fleet/machines/[machineId]/resources/route.ts) | |
| `/api/fleet/machines/{machineId}/teams` | POST | [source](../../src/app/api/fleet/machines/[machineId]/teams/route.ts) | |
| `/api/fleet/machines/{machineId}/teams/{teamId}` | GET, PATCH | [source](../../src/app/api/fleet/machines/[machineId]/teams/[teamId]/route.ts) | |
| `/api/fleet/machines/{machineId}/teams/{teamId}/events` | GET | [source](../../src/app/api/fleet/machines/[machineId]/teams/[teamId]/events/route.ts) | |
| `/api/fleet/machines/{machineId}/use` | POST | [source](../../src/app/api/fleet/machines/[machineId]/use/route.ts) | |
| `/api/fleet/machines/{machineId}/v1/models` | GET | [source](../../src/app/api/fleet/machines/[machineId]/v1/models/route.ts) | |
| `/api/fleet/machines/{machineId}/v1/responses` | POST | [source](../../src/app/api/fleet/machines/[machineId]/v1/responses/route.ts) | |
| `/api/fleet/machines/{machineId}/v1/responses/{responseId}/cancel` | POST | [source](../../src/app/api/fleet/machines/[machineId]/v1/responses/[responseId]/cancel/route.ts) | |
| `/api/fleet/offers` | GET | [source](../../src/app/api/fleet/offers/route.ts) | |
| `/api/fleet/protocol/card` | GET | [source](../../src/app/api/fleet/protocol/card/route.ts) | |
| `/api/fleet/protocol/inbox` | GET | [source](../../src/app/api/fleet/protocol/inbox/route.ts) | |
| `/api/fleet/protocol/pair` | POST | [source](../../src/app/api/fleet/protocol/pair/route.ts) | |
| `/api/fleet/protocol/reply` | POST | [source](../../src/app/api/fleet/protocol/reply/route.ts) | |
| `/api/fleet/protocol/rpc` | POST | [source](../../src/app/api/fleet/protocol/rpc/route.ts) | |
| `/api/fleet/protocol/unlink` | POST | [source](../../src/app/api/fleet/protocol/unlink/route.ts) | |
| `/api/fleet/reach` | GET, PATCH | [source](../../src/app/api/fleet/reach/route.ts) | |
| `/api/fleet/reach/address` | POST | [source](../../src/app/api/fleet/reach/address/route.ts) | |
| `/api/fleet/reach/card` | GET, POST | [source](../../src/app/api/fleet/reach/card/route.ts) | |
| `/api/fleet/receive` | POST | [source](../../src/app/api/fleet/receive/route.ts) | |
| `/api/fleet/receive/in-step` | POST | [source](../../src/app/api/fleet/receive/in-step/route.ts) | |
| `/api/fleet/remove` | POST | [source](../../src/app/api/fleet/remove/route.ts) | |
| `/api/fleet/swarms/{swarmId}/action` | POST | [source](../../src/app/api/fleet/swarms/[swarmId]/action/route.ts) | |
| `/api/fleet/this` | GET, PATCH | [source](../../src/app/api/fleet/this/route.ts) | |
| `/api/flow` | GET, POST | [source](../../src/app/api/flow/route.ts) | |
| `/api/flow/assist` | POST | [source](../../src/app/api/flow/assist/route.ts) | |
| `/api/flow/built-in` | GET, POST | [source](../../src/app/api/flow/built-in/route.ts) | |
| `/api/flow/compile` | POST | [source](../../src/app/api/flow/compile/route.ts) | |
| `/api/flow/generate` | POST | [source](../../src/app/api/flow/generate/route.ts) | |
| `/api/flow/generate/visual` | POST | [source](../../src/app/api/flow/generate/visual/route.ts) | |
| `/api/flow/improve` | POST | [source](../../src/app/api/flow/improve/route.ts) | |
| `/api/flow/list` | GET | [source](../../src/app/api/flow/list/route.ts) | |
| `/api/flow/model-agent` | POST | [source](../../src/app/api/flow/model-agent/route.ts) | |
| `/api/flow/prompt-renderer` | POST | [source](../../src/app/api/flow/prompt-renderer/route.ts) | |
| `/api/flow/quick-chat` | POST | [source](../../src/app/api/flow/quick-chat/route.ts) | |
| `/api/flow/repair` | POST | [source](../../src/app/api/flow/repair/route.ts) | |
| `/api/flow/{id}` | DELETE, GET, PATCH, PUT | [source](../../src/app/api/flow/[id]/route.ts) | |
| `/api/flow/{id}/changes` | POST | [source](../../src/app/api/flow/[id]/changes/route.ts) | |
| `/api/flow/{id}/models` | GET | [source](../../src/app/api/flow/[id]/models/route.ts) | |
| `/api/flow/{id}/tries` | GET | [source](../../src/app/api/flow/[id]/tries/route.ts) | |
| `/api/flow/{id}/use` | GET | [source](../../src/app/api/flow/[id]/use/route.ts) | |
| `/api/flow/{id}/versions` | GET | [source](../../src/app/api/flow/[id]/versions/route.ts) | |
| `/api/flow/{id}/versions/{versionId}` | GET | [source](../../src/app/api/flow/[id]/versions/[versionId]/route.ts) | |
| `/api/git` | POST | [source](../../src/app/api/git/route.ts) | |
| `/api/harness` | GET, POST | [source](../../src/app/api/harness/route.ts) | |
| `/api/harness/comparisons` | GET, POST | [source](../../src/app/api/harness/comparisons/route.ts) | |
| `/api/harness/comparisons/{id}` | DELETE, GET | [source](../../src/app/api/harness/comparisons/[id]/route.ts) | |
| `/api/harness/examples` | GET | [source](../../src/app/api/harness/examples/route.ts) | |
| `/api/harness/profiles` | GET, POST | [source](../../src/app/api/harness/profiles/route.ts) | |
| `/api/harness/{id}` | DELETE, GET, POST | [source](../../src/app/api/harness/[id]/route.ts) | |
| `/api/history` | GET, POST | [source](../../src/app/api/history/route.ts) | |
| `/api/human-tasks` | GET | [source](../../src/app/api/human-tasks/route.ts) | |
| `/api/human-tasks/{requestId}` | GET, POST | [source](../../src/app/api/human-tasks/[requestId]/route.ts) | |
| `/api/init` | GET | [source](../../src/app/api/init/route.ts) | |
| `/api/keep-awake` | GET, PUT | [source](../../src/app/api/keep-awake/route.ts) | |
| `/api/list-order` | GET, PUT | [source](../../src/app/api/list-order/route.ts) | |
| `/api/local-models/capability` | GET | [source](../../src/app/api/local-models/capability/route.ts) | |
| `/api/local-models/connect` | POST | [source](../../src/app/api/local-models/connect/route.ts) | |
| `/api/local-models/pull` | DELETE, POST | [source](../../src/app/api/local-models/pull/route.ts) | |
| `/api/local-models/suggest` | GET | [source](../../src/app/api/local-models/suggest/route.ts) | |
| `/api/mcp-registry` | GET | [source](../../src/app/api/mcp-registry/route.ts) | |
| `/api/mcp-registry/spotlight` | GET, POST | [source](../../src/app/api/mcp-registry/spotlight/route.ts) | |
| `/api/mcp/app-consent` | DELETE, GET, POST | [source](../../src/app/api/mcp/app-consent/route.ts) | |
| `/api/mcp/app-sandbox` | GET | [source](../../src/app/api/mcp/app-sandbox/route.ts) | |
| `/api/mcp/assistant` | POST | [source](../../src/app/api/mcp/assistant/route.ts) | |
| `/api/mcp/bundles` | POST | [source](../../src/app/api/mcp/bundles/route.ts) | |
| `/api/mcp/cancel` | POST | [source](../../src/app/api/mcp/cancel/route.ts) | |
| `/api/mcp/flujo/authoring` | POST | [source](../../src/app/api/mcp/flujo/authoring/route.ts) | |
| `/api/mcp/flujo/automation` | POST | [source](../../src/app/api/mcp/flujo/automation/route.ts) | |
| `/api/mcp/flujo/flows` | POST | [source](../../src/app/api/mcp/flujo/flows/route.ts) | |
| `/api/mcp/flujo/resources` | GET | [source](../../src/app/api/mcp/flujo/resources/route.ts) | |
| `/api/mcp/flujo/resources/read` | POST | [source](../../src/app/api/mcp/flujo/resources/read/route.ts) | |
| `/api/mcp/flujo/servers` | POST | [source](../../src/app/api/mcp/flujo/servers/route.ts) | |
| `/api/mcp/flujo/skills` | GET, POST | [source](../../src/app/api/mcp/flujo/skills/route.ts) | |
| `/api/mcp/flujo/state` | POST | [source](../../src/app/api/mcp/flujo/state/route.ts) | |
| `/api/mcp/flujo/tools` | GET | [source](../../src/app/api/mcp/flujo/tools/route.ts) | |
| `/api/mcp/installations` | POST | [source](../../src/app/api/mcp/installations/route.ts) | |
| `/api/mcp/model-risk-assessment` | POST | [source](../../src/app/api/mcp/model-risk-assessment/route.ts) | |
| `/api/mcp/oauth-capability` | POST | [source](../../src/app/api/mcp/oauth-capability/route.ts) | `POST /api/mcp/test-connection` answers `requiresAuthentication` when the app asks for a sign-in. |
| `/api/mcp/resolve` | POST | [source](../../src/app/api/mcp/resolve/route.ts) | |
| `/api/mcp/security-review` | POST | [source](../../src/app/api/mcp/security-review/route.ts) | |
| `/api/mcp/security-review/scanner` | GET, POST | [source](../../src/app/api/mcp/security-review/scanner/route.ts) | |
| `/api/mcp/servers` | GET, POST | [source](../../src/app/api/mcp/servers/route.ts) | |
| `/api/mcp/servers/{name}` | DELETE, GET, PUT | [source](../../src/app/api/mcp/servers/[name]/route.ts) | |
| `/api/mcp/servers/{name}/events` | GET | [source](../../src/app/api/mcp/servers/[name]/events/route.ts) | |
| `/api/mcp/servers/{name}/host-consent` | DELETE, GET, POST | [source](../../src/app/api/mcp/servers/[name]/host-consent/route.ts) | |
| `/api/mcp/servers/{name}/installation` | DELETE, GET, POST | [source](../../src/app/api/mcp/servers/[name]/installation/route.ts) | |
| `/api/mcp/servers/{name}/people` | PUT | [source](../../src/app/api/mcp/servers/[name]/people/route.ts) | |
| `/api/mcp/servers/{name}/prompts` | GET | [source](../../src/app/api/mcp/servers/[name]/prompts/route.ts) | |
| `/api/mcp/servers/{name}/prompts/get` | POST | [source](../../src/app/api/mcp/servers/[name]/prompts/get/route.ts) | |
| `/api/mcp/servers/{name}/resources` | GET | [source](../../src/app/api/mcp/servers/[name]/resources/route.ts) | |
| `/api/mcp/servers/{name}/resources/read` | GET | [source](../../src/app/api/mcp/servers/[name]/resources/read/route.ts) | |
| `/api/mcp/servers/{name}/restart` | POST | [source](../../src/app/api/mcp/servers/[name]/restart/route.ts) | |
| `/api/mcp/servers/{name}/skills` | GET | [source](../../src/app/api/mcp/servers/[name]/skills/route.ts) | |
| `/api/mcp/servers/{name}/skills/approve` | POST | [source](../../src/app/api/mcp/servers/[name]/skills/approve/route.ts) | |
| `/api/mcp/servers/{name}/skills/get` | POST | [source](../../src/app/api/mcp/servers/[name]/skills/get/route.ts) | |
| `/api/mcp/servers/{name}/skills/load` | POST | [source](../../src/app/api/mcp/servers/[name]/skills/load/route.ts) | |
| `/api/mcp/servers/{name}/status` | GET | [source](../../src/app/api/mcp/servers/[name]/status/route.ts) | |
| `/api/mcp/servers/{name}/stdio-oauth/confirm` | POST | [source](../../src/app/api/mcp/servers/[name]/stdio-oauth/confirm/route.ts) | |
| `/api/mcp/servers/{name}/stdio-oauth/start` | DELETE, POST | [source](../../src/app/api/mcp/servers/[name]/stdio-oauth/start/route.ts) | |
| `/api/mcp/servers/{name}/tools` | GET | [source](../../src/app/api/mcp/servers/[name]/tools/route.ts) | |
| `/api/mcp/servers/{name}/tools/{toolName}` | POST | [source](../../src/app/api/mcp/servers/[name]/tools/[toolName]/route.ts) | |
| `/api/mcp/servers/{name}/tools/{toolName}/stream` | POST | [source](../../src/app/api/mcp/servers/[name]/tools/[toolName]/stream/route.ts) | |
| `/api/mcp/status` | GET | [source](../../src/app/api/mcp/status/route.ts) | |
| `/api/mcp/test-connection` | POST | [source](../../src/app/api/mcp/test-connection/route.ts) | |
| `/api/mcp/test-connection/stream` | POST | [source](../../src/app/api/mcp/test-connection/stream/route.ts) | `POST /api/mcp/installations` adds the app and `GET /api/mcp/servers/{name}/installation` shows what it writes meanwhile. |
| `/api/mcp/usage` | GET | [source](../../src/app/api/mcp/usage/route.ts) | |
| `/api/missing` | GET | [source](../../src/app/api/missing/route.ts) | |
| `/api/model` | GET, POST | [source](../../src/app/api/model/route.ts) | |
| `/api/model/allowance` | GET, POST | [source](../../src/app/api/model/allowance/route.ts) | |
| `/api/model/antigravity/sign-in` | POST | [source](../../src/app/api/model/antigravity/sign-in/route.ts) | |
| `/api/model/antigravity/sign-in/{attemptId}` | DELETE, POST | [source](../../src/app/api/model/antigravity/sign-in/[attemptId]/route.ts) | |
| `/api/model/antigravity/sign-out` | POST | [source](../../src/app/api/model/antigravity/sign-out/route.ts) | |
| `/api/model/codex/sign-in` | POST | [source](../../src/app/api/model/codex/sign-in/route.ts) | |
| `/api/model/codex/sign-in/{id}` | DELETE, GET | [source](../../src/app/api/model/codex/sign-in/[id]/route.ts) | |
| `/api/model/key` | POST | [source](../../src/app/api/model/key/route.ts) | |
| `/api/model/provider` | POST | [source](../../src/app/api/model/provider/route.ts) | |
| `/api/model/subscriptions` | GET, POST | [source](../../src/app/api/model/subscriptions/route.ts) | |
| `/api/model/test` | POST | [source](../../src/app/api/model/test/route.ts) | |
| `/api/model/{id}` | DELETE, GET, PATCH, PUT | [source](../../src/app/api/model/[id]/route.ts) | |
| `/api/needs-you` | GET | [source](../../src/app/api/needs-you/route.ts) | |
| `/api/needs-you/{id}` | POST | [source](../../src/app/api/needs-you/[id]/route.ts) | |
| `/api/network-exposure` | GET, PATCH | [source](../../src/app/api/network-exposure/route.ts) | |
| `/api/oauth/callback` | GET, POST | [source](../../src/app/api/oauth/callback/route.ts) | |
| `/api/oauth/initiate` | POST | [source](../../src/app/api/oauth/initiate/route.ts) | |
| `/api/oauth/reset` | POST | [source](../../src/app/api/oauth/reset/route.ts) | |
| `/api/operations/status` | GET | [source](../../src/app/api/operations/status/route.ts) | |
| `/api/original-owner` | GET, POST | [source](../../src/app/api/original-owner/route.ts) | |
| `/api/owner/bootstrap` | GET, POST | [source](../../src/app/api/owner/bootstrap/route.ts) | |
| `/api/owner/session` | DELETE, GET, POST | [source](../../src/app/api/owner/session/route.ts) | |
| `/api/packages/build` | POST | [source](../../src/app/api/packages/build/route.ts) | |
| `/api/packages/derive-secrets` | POST | [source](../../src/app/api/packages/derive-secrets/route.ts) | |
| `/api/packages/install` | POST | [source](../../src/app/api/packages/install/route.ts) | |
| `/api/packages/install/changes` | POST | [source](../../src/app/api/packages/install/changes/route.ts) | |
| `/api/packages/install/status` | GET | [source](../../src/app/api/packages/install/status/route.ts) | The answer of `POST /api/packages/install` is that summary, and `GET /api/packages/installed` lists what is installed. |
| `/api/packages/installed` | GET | [source](../../src/app/api/packages/installed/route.ts) | |
| `/api/packages/resolve` | POST | [source](../../src/app/api/packages/resolve/route.ts) | |
| `/api/packages/scan-targets` | POST | [source](../../src/app/api/packages/scan-targets/route.ts) | |
| `/api/packages/search` | GET | [source](../../src/app/api/packages/search/route.ts) | |
| `/api/packages/uninstall` | POST | [source](../../src/app/api/packages/uninstall/route.ts) | |
| `/api/permissions` | DELETE, GET, PUT | [source](../../src/app/api/permissions/route.ts) | |
| `/api/persona-recovery` | POST | [source](../../src/app/api/persona-recovery/route.ts) | |
| `/api/phones` | GET, PUT | [source](../../src/app/api/phones/route.ts) | |
| `/api/phones/here` | POST | [source](../../src/app/api/phones/here/route.ts) | |
| `/api/phones/way-in` | GET | [source](../../src/app/api/phones/way-in/route.ts) | |
| `/api/phones/{id}` | DELETE | [source](../../src/app/api/phones/[id]/route.ts) | |
| `/api/phones/{id}/try` | POST | [source](../../src/app/api/phones/[id]/try/route.ts) | |
| `/api/planned-executions` | GET, PATCH, POST | [source](../../src/app/api/planned-executions/route.ts) | |
| `/api/planned-executions/preview-schedule` | POST | [source](../../src/app/api/planned-executions/preview-schedule/route.ts) | |
| `/api/planned-executions/reconcile` | POST | [source](../../src/app/api/planned-executions/reconcile/route.ts) | |
| `/api/planned-executions/runs` | GET | [source](../../src/app/api/planned-executions/runs/route.ts) | |
| `/api/planned-executions/{id}` | DELETE, GET, PATCH | [source](../../src/app/api/planned-executions/[id]/route.ts) | |
| `/api/planned-executions/{id}/run` | POST | [source](../../src/app/api/planned-executions/[id]/run/route.ts) | |
| `/api/planned-executions/{id}/runs` | GET | [source](../../src/app/api/planned-executions/[id]/runs/route.ts) | |
| `/api/planned-executions/{id}/starts` | DELETE | [source](../../src/app/api/planned-executions/[id]/starts/route.ts) | |
| `/api/planned-executions/{id}/worker-recovery` | POST | [source](../../src/app/api/planned-executions/[id]/worker-recovery/route.ts) | |
| `/api/projects` | GET, POST | [source](../../src/app/api/projects/route.ts) | |
| `/api/reference-search/apps` | GET | [source](../../src/app/api/reference-search/apps/route.ts) | |
| `/api/reference-search/files` | GET | [source](../../src/app/api/reference-search/files/route.ts) | |
| `/api/registry/auth` | DELETE, GET, POST | [source](../../src/app/api/registry/auth/route.ts) | |
| `/api/registry/auth/resend` | POST | [source](../../src/app/api/registry/auth/resend/route.ts) | |
| `/api/registry/auth/reset` | POST | [source](../../src/app/api/registry/auth/reset/route.ts) | |
| `/api/registry/feedback` | POST | [source](../../src/app/api/registry/feedback/route.ts) | |
| `/api/registry/oauth/callback` | GET | [source](../../src/app/api/registry/oauth/callback/route.ts) | |
| `/api/registry/oauth/initiate` | POST | [source](../../src/app/api/registry/oauth/initiate/route.ts) | |
| `/api/registry/packages` | DELETE | [source](../../src/app/api/registry/packages/route.ts) | |
| `/api/registry/publish` | POST | [source](../../src/app/api/registry/publish/route.ts) | |
| `/api/registry/settings` | GET, POST | [source](../../src/app/api/registry/settings/route.ts) | |
| `/api/restore` | POST | [source](../../src/app/api/restore/route.ts) | |
| `/api/runs/active` | GET | [source](../../src/app/api/runs/active/route.ts) | |
| `/api/runtime-environment` | GET, PATCH, PUT | [source](../../src/app/api/runtime-environment/route.ts) | |
| `/api/setup/ai-cli` | GET, POST | [source](../../src/app/api/setup/ai-cli/route.ts) | |
| `/api/snapshot/abort` | POST | [source](../../src/app/api/snapshot/abort/route.ts) | |
| `/api/snapshot/begin` | POST | [source](../../src/app/api/snapshot/begin/route.ts) | |
| `/api/snapshot/download` | GET | [source](../../src/app/api/snapshot/download/route.ts) | |
| `/api/snapshot/finalize` | POST | [source](../../src/app/api/snapshot/finalize/route.ts) | |
| `/api/snapshot/info` | GET | [source](../../src/app/api/snapshot/info/route.ts) | |
| `/api/snapshot/status` | GET | [source](../../src/app/api/snapshot/status/route.ts) | |
| `/api/snapshots` | GET, PATCH | [source](../../src/app/api/snapshots/route.ts) | |
| `/api/snapshots/cleanup` | POST | [source](../../src/app/api/snapshots/cleanup/route.ts) | |
| `/api/snapshots/open-folder` | POST | [source](../../src/app/api/snapshots/open-folder/route.ts) | |
| `/api/start-with-computer` | GET, PUT | [source](../../src/app/api/start-with-computer/route.ts) | |
| `/api/statistics` | GET | [source](../../src/app/api/statistics/route.ts) | |
| `/api/statistics/month` | GET, PUT | [source](../../src/app/api/statistics/month/route.ts) | |
| `/api/storage` | DELETE, GET, POST | [source](../../src/app/api/storage/route.ts) | |
| `/api/storage-status` | GET | [source](../../src/app/api/storage-status/route.ts) | |
| `/api/storage-usage` | GET, POST | [source](../../src/app/api/storage-usage/route.ts) | |
| `/api/team-copy` | GET, POST | [source](../../src/app/api/team-copy/route.ts) | |
| `/api/telemetry/daily-active` | GET, POST | [source](../../src/app/api/telemetry/daily-active/route.ts) | |
| `/api/telemetry/daily-active/notice` | GET, POST | [source](../../src/app/api/telemetry/daily-active/notice/route.ts) | |
| `/api/tickets` | DELETE, GET, POST | [source](../../src/app/api/tickets/route.ts) | |
| `/api/tickets/{id}` | DELETE, GET, PATCH | [source](../../src/app/api/tickets/[id]/route.ts) | |
| `/api/tool-result-limit` | GET, PATCH | [source](../../src/app/api/tool-result-limit/route.ts) | |
| `/api/transcription` | POST | [source](../../src/app/api/transcription/route.ts) | |
| `/api/trash` | GET | [source](../../src/app/api/trash/route.ts) | |
| `/api/trash/{id}` | DELETE | [source](../../src/app/api/trash/[id]/route.ts) | |
| `/api/trash/{id}/restore` | POST | [source](../../src/app/api/trash/[id]/restore/route.ts) | |
| `/api/ultrateam` | GET, POST | [source](../../src/app/api/ultrateam/route.ts) | |
| `/api/ultrateam/models` | GET | [source](../../src/app/api/ultrateam/models/route.ts) | |
| `/api/ultrateam/remote/turn` | DELETE, POST | [source](../../src/app/api/ultrateam/remote/turn/route.ts) | |
| `/api/ultrateam/settings` | GET, PUT | [source](../../src/app/api/ultrateam/settings/route.ts) | |
| `/api/ultrateam/{teamId}` | GET, PATCH | [source](../../src/app/api/ultrateam/[teamId]/route.ts) | |
| `/api/ultrateam/{teamId}/events` | GET | [source](../../src/app/api/ultrateam/[teamId]/events/route.ts) | |
| `/api/ultrateam/{teamId}/members/{member}/board` | POST | [source](../../src/app/api/ultrateam/[teamId]/members/[member]/board/route.ts) | |
| `/api/update` | GET, POST | [source](../../src/app/api/update/route.ts) | |
| `/api/uploads/{uploadId}` | DELETE, PUT | [source](../../src/app/api/uploads/[uploadId]/route.ts) | |
| `/api/waves` | GET | [source](../../src/app/api/waves/route.ts) | |
| `/api/webhooks/mcp/{id}` | POST | [source](../../src/app/api/webhooks/mcp/[id]/route.ts) | |
| `/api/webhooks/{id}` | POST | [source](../../src/app/api/webhooks/[id]/route.ts) | |
| `/api/websites` | DELETE, GET, POST | [source](../../src/app/api/websites/route.ts) | |
| `/api/worker/status` | GET | [source](../../src/app/api/worker/status/route.ts) | |
| `/api/workflow-commands` | DELETE, GET | [source](../../src/app/api/workflow-commands/route.ts) | |
| `/api/workspaces` | DELETE, GET, PATCH, POST | [source](../../src/app/api/workspaces/route.ts) | |
| `/api/workspaces/deleted` | GET | [source](../../src/app/api/workspaces/deleted/route.ts) | |
| `/api/workspaces/deleted/{name}` | DELETE, GET, POST | [source](../../src/app/api/workspaces/deleted/[name]/route.ts) | |
| `/mcp-flows` | DELETE, GET, POST | [source](../../src/app/mcp-flows/route.ts) | |
| `/mcp-proxy/{server}` | DELETE, GET, POST | [source](../../src/app/mcp-proxy/[server]/route.ts) | |
| `/v1/a2a` | GET, POST | [source](../../src/app/v1/a2a/route.ts) | |
| `/v1/a2a/card` | GET | [source](../../src/app/v1/a2a/card/route.ts) | |
| `/v1/chat/completions` | GET, POST | [source](../../src/app/v1/chat/completions/route.ts) | |
| `/v1/chat/conversation-chains` | GET | [source](../../src/app/v1/chat/conversation-chains/route.ts) | `GET /v1/chat/conversations/{conversationId}/helpers` lists the helpers of a chat, and `GET /v1/chat/conversations/list` all chats. |
| `/v1/chat/conversations` | DELETE, GET, POST | [source](../../src/app/v1/chat/conversations/route.ts) | |
| `/v1/chat/conversations/delete` | POST | [source](../../src/app/v1/chat/conversations/delete/route.ts) | |
| `/v1/chat/conversations/filters` | GET | [source](../../src/app/v1/chat/conversations/filters/route.ts) | |
| `/v1/chat/conversations/ids` | GET | [source](../../src/app/v1/chat/conversations/ids/route.ts) | |
| `/v1/chat/conversations/list` | GET | [source](../../src/app/v1/chat/conversations/list/route.ts) | |
| `/v1/chat/conversations/marks` | PATCH | [source](../../src/app/v1/chat/conversations/marks/route.ts) | |
| `/v1/chat/conversations/people` | POST | [source](../../src/app/v1/chat/conversations/people/route.ts) | |
| `/v1/chat/conversations/restore` | POST | [source](../../src/app/v1/chat/conversations/restore/route.ts) | |
| `/v1/chat/conversations/search` | GET | [source](../../src/app/v1/chat/conversations/search/route.ts) | |
| `/v1/chat/conversations/{conversationId}` | DELETE, GET, PATCH | [source](../../src/app/v1/chat/conversations/[conversationId]/route.ts) | |
| `/v1/chat/conversations/{conversationId}/breakpoints` | PUT | [source](../../src/app/v1/chat/conversations/[conversationId]/breakpoints/route.ts) | |
| `/v1/chat/conversations/{conversationId}/cancel` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/cancel/route.ts) | |
| `/v1/chat/conversations/{conversationId}/compact` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/compact/route.ts) | |
| `/v1/chat/conversations/{conversationId}/debug/attach` | DELETE, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/debug/attach/route.ts) | |
| `/v1/chat/conversations/{conversationId}/debug/continue` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/debug/continue/route.ts) | |
| `/v1/chat/conversations/{conversationId}/debug/state` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/debug/state/route.ts) | |
| `/v1/chat/conversations/{conversationId}/debug/step` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/debug/step/route.ts) | |
| `/v1/chat/conversations/{conversationId}/disabled-messages` | PATCH | [source](../../src/app/v1/chat/conversations/[conversationId]/disabled-messages/route.ts) | |
| `/v1/chat/conversations/{conversationId}/edit-state` | PATCH | [source](../../src/app/v1/chat/conversations/[conversationId]/edit-state/route.ts) | |
| `/v1/chat/conversations/{conversationId}/events` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/events/route.ts) | |
| `/v1/chat/conversations/{conversationId}/files` | GET, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/files/route.ts) | |
| `/v1/chat/conversations/{conversationId}/files/content` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/files/content/route.ts) | |
| `/v1/chat/conversations/{conversationId}/flow` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/flow/route.ts) | |
| `/v1/chat/conversations/{conversationId}/fork` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/fork/route.ts) | |
| `/v1/chat/conversations/{conversationId}/goal` | DELETE, GET, PATCH, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/goal/route.ts) | |
| `/v1/chat/conversations/{conversationId}/helpers` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/helpers/route.ts) | |
| `/v1/chat/conversations/{conversationId}/inject` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/inject/route.ts) | |
| `/v1/chat/conversations/{conversationId}/messages` | GET, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/messages/route.ts) | |
| `/v1/chat/conversations/{conversationId}/messages/{clientId}` | DELETE, PATCH | [source](../../src/app/v1/chat/conversations/[conversationId]/messages/[clientId]/route.ts) | |
| `/v1/chat/conversations/{conversationId}/model-turns` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/model-turns/route.ts) | |
| `/v1/chat/conversations/{conversationId}/model-turns/{dispatchId}` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]/route.ts) | |
| `/v1/chat/conversations/{conversationId}/model-turns/{dispatchId}/media/{mediaId}` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]/media/[mediaId]/route.ts) | |
| `/v1/chat/conversations/{conversationId}/open` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/open/route.ts) | |
| `/v1/chat/conversations/{conversationId}/recovery` | GET, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/recovery/route.ts) | |
| `/v1/chat/conversations/{conversationId}/resources` | GET, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/resources/route.ts) | |
| `/v1/chat/conversations/{conversationId}/resources/{resourceId}/content` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/resources/[resourceId]/content/route.ts) | |
| `/v1/chat/conversations/{conversationId}/respond` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/respond/route.ts) | |
| `/v1/chat/conversations/{conversationId}/revert` | GET, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/revert/route.ts) | |
| `/v1/chat/conversations/{conversationId}/save-as-agent` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/save-as-agent/route.ts) | |
| `/v1/chat/conversations/{conversationId}/search` | GET | [source](../../src/app/v1/chat/conversations/[conversationId]/search/route.ts) | |
| `/v1/chat/conversations/{conversationId}/setup` | PATCH | [source](../../src/app/v1/chat/conversations/[conversationId]/setup/route.ts) | |
| `/v1/chat/conversations/{conversationId}/stop` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/stop/route.ts) | |
| `/v1/chat/conversations/{conversationId}/truncate` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/truncate/route.ts) | `GET /v1/chat/conversations/{conversationId}/revert` shows what goes, `POST` with the mode `chat-only` takes it out, and that can be undone. |
| `/v1/chat/conversations/{conversationId}/ultracode` | GET, PUT | [source](../../src/app/v1/chat/conversations/[conversationId]/ultracode/route.ts) | |
| `/v1/chat/conversations/{conversationId}/wire-preview` | POST | [source](../../src/app/v1/chat/conversations/[conversationId]/wire-preview/route.ts) | |
| `/v1/chat/conversations/{conversationId}/workflows` | GET, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/workflows/route.ts) | |
| `/v1/chat/conversations/{conversationId}/workflows/{runId}` | GET, POST | [source](../../src/app/v1/chat/conversations/[conversationId]/workflows/[runId]/route.ts) | |
| `/v1/chat/events` | GET | [source](../../src/app/v1/chat/events/route.ts) | |
| `/v1/chat/new-chat` | DELETE, GET, POST | [source](../../src/app/v1/chat/new-chat/route.ts) | |
| `/v1/chat/stream` | GET | [source](../../src/app/v1/chat/stream/route.ts) | |
| `/v1/flows/{flowRef}/readiness` | GET | [source](../../src/app/v1/flows/[flowRef]/readiness/route.ts) | |
| `/v1/meetings` | GET, POST | [source](../../src/app/v1/meetings/route.ts) | |
| `/v1/meetings/consult` | POST | [source](../../src/app/v1/meetings/consult/route.ts) | |
| `/v1/meetings/{meetingId}` | GET, PATCH | [source](../../src/app/v1/meetings/[meetingId]/route.ts) | |
| `/v1/meetings/{meetingId}/cancel` | POST | [source](../../src/app/v1/meetings/[meetingId]/cancel/route.ts) | |
| `/v1/meetings/{meetingId}/events` | GET | [source](../../src/app/v1/meetings/[meetingId]/events/route.ts) | |
| `/v1/meetings/{meetingId}/interventions` | POST | [source](../../src/app/v1/meetings/[meetingId]/interventions/route.ts) | |
| `/v1/meetings/{meetingId}/participants` | POST | [source](../../src/app/v1/meetings/[meetingId]/participants/route.ts) | |
| `/v1/meetings/{meetingId}/private-notes` | GET, POST | [source](../../src/app/v1/meetings/[meetingId]/private-notes/route.ts) | |
| `/v1/meetings/{meetingId}/promote` | POST | [source](../../src/app/v1/meetings/[meetingId]/promote/route.ts) | |
| `/v1/meetings/{meetingId}/resume` | POST | [source](../../src/app/v1/meetings/[meetingId]/resume/route.ts) | |
| `/v1/meetings/{meetingId}/start` | POST | [source](../../src/app/v1/meetings/[meetingId]/start/route.ts) | |
| `/v1/meetings/{meetingId}/teams` | GET, POST | [source](../../src/app/v1/meetings/[meetingId]/teams/route.ts) | |
| `/v1/messages` | POST | [source](../../src/app/v1/messages/route.ts) | |
| `/v1/messages/count_tokens` | POST | [source](../../src/app/v1/messages/count_tokens/route.ts) | |
| `/v1/models` | GET | [source](../../src/app/v1/models/route.ts) | |
| `/v1/models/{modelId}` | GET | [source](../../src/app/v1/models/[modelId]/route.ts) | |
| `/v1/persona-drafts` | GET, POST | [source](../../src/app/v1/persona-drafts/route.ts) | |
| `/v1/persona-drafts/{draftId}` | DELETE, GET, PATCH | [source](../../src/app/v1/persona-drafts/[draftId]/route.ts) | |
| `/v1/personas` | GET, POST | [source](../../src/app/v1/personas/route.ts) | |
| `/v1/personas/memory-settings` | GET, PATCH | [source](../../src/app/v1/personas/memory-settings/route.ts) | |
| `/v1/personas/overview` | GET | [source](../../src/app/v1/personas/overview/route.ts) | |
| `/v1/personas/readiness` | POST | [source](../../src/app/v1/personas/readiness/route.ts) | |
| `/v1/personas/settings-options` | GET | [source](../../src/app/v1/personas/settings-options/route.ts) | |
| `/v1/personas/summary` | GET | [source](../../src/app/v1/personas/summary/route.ts) | |
| `/v1/personas/{personaId}` | DELETE, GET, PATCH | [source](../../src/app/v1/personas/[personaId]/route.ts) | `GET /v1/personas/{personaId}/page` gives its state and tasks, `GET /v1/personas/{personaId}/notes` its notes, and `GET /v1/personas/{personaId}/history` its chats and what it did. |
| `/v1/personas/{personaId}/app-grants` | GET, POST | [source](../../src/app/v1/personas/[personaId]/app-grants/route.ts) | |
| `/v1/personas/{personaId}/app-grants/{grantId}` | DELETE, PATCH | [source](../../src/app/v1/personas/[personaId]/app-grants/[grantId]/route.ts) | |
| `/v1/personas/{personaId}/app-grants/{grantId}/launch` | POST | [source](../../src/app/v1/personas/[personaId]/app-grants/[grantId]/launch/route.ts) | |
| `/v1/personas/{personaId}/behaviors/{behaviorId}/activate` | POST | [source](../../src/app/v1/personas/[personaId]/behaviors/[behaviorId]/activate/route.ts) | |
| `/v1/personas/{personaId}/composition` | GET, PATCH | [source](../../src/app/v1/personas/[personaId]/composition/route.ts) | |
| `/v1/personas/{personaId}/composition/behaviors` | POST | [source](../../src/app/v1/personas/[personaId]/composition/behaviors/route.ts) | |
| `/v1/personas/{personaId}/composition/copy` | POST | [source](../../src/app/v1/personas/[personaId]/composition/copy/route.ts) | |
| `/v1/personas/{personaId}/core/reconcile` | POST | [source](../../src/app/v1/personas/[personaId]/core/reconcile/route.ts) | |
| `/v1/personas/{personaId}/deletion-preview` | GET | [source](../../src/app/v1/personas/[personaId]/deletion-preview/route.ts) | |
| `/v1/personas/{personaId}/duplicate` | POST | [source](../../src/app/v1/personas/[personaId]/duplicate/route.ts) | |
| `/v1/personas/{personaId}/execution-preview` | GET | [source](../../src/app/v1/personas/[personaId]/execution-preview/route.ts) | |
| `/v1/personas/{personaId}/export` | POST | [source](../../src/app/v1/personas/[personaId]/export/route.ts) | |
| `/v1/personas/{personaId}/export-preview` | POST | [source](../../src/app/v1/personas/[personaId]/export-preview/route.ts) | |
| `/v1/personas/{personaId}/goal-admissions/{admissionKey}` | GET, PUT | [source](../../src/app/v1/personas/[personaId]/goal-admissions/[admissionKey]/route.ts) | |
| `/v1/personas/{personaId}/history` | GET | [source](../../src/app/v1/personas/[personaId]/history/route.ts) | |
| `/v1/personas/{personaId}/history/{key}` | GET | [source](../../src/app/v1/personas/[personaId]/history/[key]/route.ts) | |
| `/v1/personas/{personaId}/improvements` | GET | [source](../../src/app/v1/personas/[personaId]/improvements/route.ts) | |
| `/v1/personas/{personaId}/improvements/{proposalId}/apply` | POST | [source](../../src/app/v1/personas/[personaId]/improvements/[proposalId]/apply/route.ts) | |
| `/v1/personas/{personaId}/improvements/{proposalId}/promote` | POST | [source](../../src/app/v1/personas/[personaId]/improvements/[proposalId]/promote/route.ts) | |
| `/v1/personas/{personaId}/improvements/{proposalId}/reject` | DELETE, POST | [source](../../src/app/v1/personas/[personaId]/improvements/[proposalId]/reject/route.ts) | |
| `/v1/personas/{personaId}/improvements/{proposalId}/undo` | POST | [source](../../src/app/v1/personas/[personaId]/improvements/[proposalId]/undo/route.ts) | |
| `/v1/personas/{personaId}/memories` | GET, POST | [source](../../src/app/v1/personas/[personaId]/memories/route.ts) | |
| `/v1/personas/{personaId}/memories/copies` | GET | [source](../../src/app/v1/personas/[personaId]/memories/copies/route.ts) | |
| `/v1/personas/{personaId}/memories/{memoryId}` | DELETE, GET | [source](../../src/app/v1/personas/[personaId]/memories/[memoryId]/route.ts) | |
| `/v1/personas/{personaId}/memories/{memoryId}/activate` | POST | [source](../../src/app/v1/personas/[personaId]/memories/[memoryId]/activate/route.ts) | |
| `/v1/personas/{personaId}/memories/{memoryId}/correct` | POST | [source](../../src/app/v1/personas/[personaId]/memories/[memoryId]/correct/route.ts) | |
| `/v1/personas/{personaId}/memories/{memoryId}/pin` | DELETE, POST | [source](../../src/app/v1/personas/[personaId]/memories/[memoryId]/pin/route.ts) | |
| `/v1/personas/{personaId}/memories/{memoryId}/resolve-conflict` | DELETE, POST | [source](../../src/app/v1/personas/[personaId]/memories/[memoryId]/resolve-conflict/route.ts) | |
| `/v1/personas/{personaId}/memories/{memoryId}/restore` | POST | [source](../../src/app/v1/personas/[personaId]/memories/[memoryId]/restore/route.ts) | |
| `/v1/personas/{personaId}/notes` | GET | [source](../../src/app/v1/personas/[personaId]/notes/route.ts) | |
| `/v1/personas/{personaId}/page` | GET | [source](../../src/app/v1/personas/[personaId]/page/route.ts) | |
| `/v1/personas/{personaId}/runtime-recovery` | POST | [source](../../src/app/v1/personas/[personaId]/runtime-recovery/route.ts) | |
| `/v1/personas/{personaId}/storage-stats` | GET | [source](../../src/app/v1/personas/[personaId]/storage-stats/route.ts) | |
| `/v1/personas/{personaId}/versions` | GET, POST | [source](../../src/app/v1/personas/[personaId]/versions/route.ts) | |
| `/v1/personas/{personaId}/work-items` | GET, POST | [source](../../src/app/v1/personas/[personaId]/work-items/route.ts) | |
| `/v1/personas/{personaId}/work-items/promote-todo` | POST | [source](../../src/app/v1/personas/[personaId]/work-items/promote-todo/route.ts) | |
| `/v1/personas/{personaId}/work-items/{workItemId}` | DELETE, GET, PATCH | [source](../../src/app/v1/personas/[personaId]/work-items/[workItemId]/route.ts) | |
| `/v1/personas/{personaId}/work-items/{workItemId}/assign` | POST | [source](../../src/app/v1/personas/[personaId]/work-items/[workItemId]/assign/route.ts) | |
| `/v1/personas/{personaId}/work-items/{workItemId}/control` | POST | [source](../../src/app/v1/personas/[personaId]/work-items/[workItemId]/control/route.ts) | |
| `/v1/personas/{personaId}/work-items/{workItemId}/runtime` | GET | [source](../../src/app/v1/personas/[personaId]/work-items/[workItemId]/runtime/route.ts) | |
| `/v1/personas/{personaId}/work-items/{workItemId}/source` | GET | [source](../../src/app/v1/personas/[personaId]/work-items/[workItemId]/source/route.ts) | |
| `/v1/responses` | POST | [source](../../src/app/v1/responses/route.ts) | |
| `/v1/responses/{responseId}/cancel` | POST | [source](../../src/app/v1/responses/[responseId]/cancel/route.ts) | |
| `/v1/roles` | GET, POST | [source](../../src/app/v1/roles/route.ts) | |
| `/v1/roles/{roleId}` | DELETE, GET, PATCH, PUT | [source](../../src/app/v1/roles/[roleId]/route.ts) | |
| `/v1/roles/{roleId}/duplicate` | POST | [source](../../src/app/v1/roles/[roleId]/duplicate/route.ts) | |
| `/v1/roles/{roleId}/impact` | GET | [source](../../src/app/v1/roles/[roleId]/impact/route.ts) | |
| `/v1/roles/{roleId}/restore` | POST | [source](../../src/app/v1/roles/[roleId]/restore/route.ts) | |
| `/v1/roles/{roleId}/rollback` | POST | [source](../../src/app/v1/roles/[roleId]/rollback/route.ts) | |
| `/v1/roles/{roleId}/versions` | GET | [source](../../src/app/v1/roles/[roleId]/versions/route.ts) | |
| `/v1/tasks/{taskId}` | DELETE, GET | [source](../../src/app/v1/tasks/[taskId]/route.ts) | |
| `/v1/{...path}` | DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT | [source](../../src/app/v1/[[...path]]/route.ts) | |
