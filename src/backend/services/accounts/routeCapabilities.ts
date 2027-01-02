import type { RouteKind, WorkspaceAction } from '@/shared/types/accounts';
import { workspaceActionForMethod } from './access';

/**
 * The kind of every HTTP route (#573), so multi-user mode (#574) knows what to
 * check before a handler runs. The kinds are explained at `ROUTE_KINDS` in
 * `src/shared/types/accounts.ts`:
 *
 * - `workspace`: needs access to the selected workspace.
 * - `host`: needs host access (it runs programs or touches server folders).
 * - `admin`: admins only.
 * - `account`: the signed-in person themself.
 * - `protocol`: another program with its own proof; the route checks it.
 *
 * Keys are the folder paths of `src/app/**\/route.ts`, with `[param]` segments.
 * `__tests__/accounts/routeCapabilities.test.ts` fails when a route is missing
 * here or listed here but gone. Adding a route means adding one line.
 *
 * Starting a program on the server is also checked where it starts, not only by
 * route: a local (stdio) MCP server outside a container and the command-line
 * model adapters (Claude Code, Codex, Antigravity) need host access wherever
 * they are started from (#574, step 574-4).
 */
export const ROUTE_CAPABILITIES = Object.freeze({
  '/.well-known/agent-card.json': 'workspace', // standard A2A Agent Card discovery
  '/api/a2a/peers': 'workspace', // registered external A2A agents
  '/api/a2a/peers/[peerId]': 'workspace',
  '/api/a2a/peers/[peerId]/invoke': 'workspace',
  '/api/accounts/automations': 'account', // what waits because its person may not run it any more; taking it over checks each workspace
  '/api/accounts/mode': 'admin', // turns multi-user mode on (allowed to anyone while it is off) or off
  '/api/accounts/news': 'account', // who invites the signed-in person, and who deleted a workspace of theirs
  '/api/accounts/session': 'account', // sign in and sign out with a name and password
  '/api/accounts/teams': 'account', // teams the signed-in person is in; each change checks the team (#575)
  '/api/accounts/devices': 'account', // where the signed-in person is signed in
  '/api/accounts/tokens': 'account', // the signed-in person's own API tokens
  '/api/accounts/users': 'admin', // people and workspace owners
  '/api/agent-permissions': 'host', // which agents may use the browser and see the screen of the server machine
  '/api/agent-capacity': 'admin', // how many runs and helpers the whole process handles at once (#1706)
  '/api/approvals': 'workspace',
  '/api/approvals/[id]': 'workspace',
  '/api/automation-map': 'workspace',
  '/api/avatar/[voiceAction]': 'workspace',
  '/api/avatar/connections': 'workspace',
  '/api/avatar/local-speech': 'workspace',
  '/api/avatar/remote/[voiceAction]': 'workspace',
  '/api/avatar/remote/availability': 'workspace',
  '/api/avatar/voice': 'workspace',
  '/api/avatar/work-model': 'workspace',
  '/api/avatar/world': 'workspace',
  '/api/backup': 'workspace',
  '/api/backups': 'workspace',
  '/api/backups/[backupId]': 'workspace',
  '/api/backups/[backupId]/file': 'workspace',
  '/api/chat-imports': 'workspace',
  '/api/chat-imports/[importId]': 'workspace',
  '/api/chat-imports/here': 'host', // reads the chats of Claude Code and Codex on the server machine
  '/api/browse': 'host', // lists folders on the server machine
  '/api/bugs/enhance': 'workspace',
  '/api/chat/attachments': 'workspace',
  '/api/chat/attachments/[id]': 'workspace',
  '/api/cloud/instance': 'protocol', // local instance challenge
  '/api/credential-migration': 'workspace',
  '/api/credential-transfer': 'workspace',
  '/api/credential-transfer/restore': 'workspace',
  '/api/cwd': 'host', // shows server folders
  '/api/dashboard': 'workspace',
  '/api/data-folder': 'admin', // the folder all workspaces lie in
  '/api/deletions': 'workspace',
  '/api/deletions/[id]/undo': 'workspace',
  '/api/diagnostics/report': 'workspace',
  '/api/edit-locks': 'workspace', // "Anna is editing" notes on shared items (#575)
  '/api/encryption/secure': 'workspace',
  '/api/encryption/system-key': 'admin', // the recovery key opens every workspace of the installation
  '/api/env': 'workspace',
  '/api/env/places': 'workspace',
  '/api/factory-observatory': 'admin', // installation-wide FACTORY connection
  '/api/factory-observatory/fleets': 'admin', // the swarm fleets' connection and controls (#1817)
  '/api/fleet': 'admin', // the Fleet page: every machine linked with this installation (#1883)
  '/api/fleet/accounts': 'admin', // installation-wide provider accounts for cloud machines (#1886)
  '/api/fleet/accounts/[accountId]': 'admin',
  '/api/fleet/accounts/[accountId]/check': 'admin',
  '/api/fleet/accounts/modal-profile': 'admin', // imports this computer's Modal login
  '/api/fleet/changes': 'admin', // what linked machines' work changed here (#1926)
  '/api/fleet/changes/[changeId]': 'admin', // compare such a change, keep it or take it back (#1926)
  '/api/fleet/copyable-settings': 'admin', // the settings this machine can copy to another one (#1887)
  '/api/fleet/directory': 'admin', // the person's linked machines and what they offer (#1890)
  '/api/fleet/events': 'admin', // live fleet events (#1883)
  '/api/fleet/introductions': 'admin', // whether this installation introduces its machines to each other (#1945)
  '/api/fleet/introductions/accept': 'protocol', // a FLUJO with "manage" here has this machine link with another; the fleet principal is checked (#1945)
  '/api/fleet/introductions/forget': 'protocol', // the introducing FLUJO removed a machine; the fleet principal is checked (#1945)
  '/api/fleet/introductions/invite': 'protocol', // a FLUJO with "manage" here asks for an invite for another machine; the fleet principal is checked (#1945)
  '/api/fleet/invites': 'admin', // an invite links another machine with the whole installation (#1883)
  '/api/fleet/linked': 'workspace', // names of linked machines, for the lists their AIs and apps stand in
  '/api/fleet/links': 'admin', // linked machines (#1883)
  '/api/fleet/links/[machineId]': 'admin', // rename, narrow or remove a link (#1883)
  '/api/fleet/links/deleted': 'admin', // machines that were disconnected here
  '/api/fleet/links/deleted/[machineId]': 'admin', // connects one again, or lets go of it
  '/api/fleet/links/preview': 'admin', // reads the card an invite leads to before linking (#1894)
  '/api/fleet/local/describe': 'admin', // what this machine tells linked machines; they act as an admin here (#1883)
  '/api/fleet/logins/codex': 'protocol', // a linked machine sends a refreshed Codex login; the fleet principal is checked (#1887)
  '/api/fleet/machines': 'admin', // makes cloud machines that cost money (#1885)
  '/api/fleet/machines/[machineId]/actions': 'admin',
  '/api/fleet/machines/actions': 'admin', // the same for several of the person's machines at once
  '/api/fleet/machines/[machineId]/ask': 'admin', // runs an agent on another of the person's machines (#1890)
  '/api/fleet/machines/[machineId]/copy': 'admin', // sends models, keys and logins to another machine (#1887)
  '/api/fleet/machines/copy': 'admin', // the same to several of the person's machines at once
  '/api/fleet/machines/[machineId]/in-step': 'admin', // what is kept in step on another machine, with keys when chosen (#1892)
  '/api/fleet/machines/[machineId]/mcp/[server]': 'protocol', // tool server relay; checks its own relay token (#1884)
  '/api/fleet/machines/[machineId]/open': 'admin', // opens another FLUJO's whole screen (#1884)
  '/api/fleet/machines/[machineId]/remove': 'admin', // deletes an agent, app or AI model on another machine (#1917)
  '/api/fleet/machines/[machineId]/resources': 'admin', // what another machine offers (#1883)
  '/api/fleet/machines/[machineId]/teams': 'admin', // starts a team on another machine (#1890)
  '/api/fleet/machines/[machineId]/teams/[teamId]': 'admin', // a team on another machine (#1890)
  '/api/fleet/machines/[machineId]/teams/[teamId]/events': 'admin', // the board history of a team on another machine (#1894)
  '/api/fleet/machines/[machineId]/use': 'admin', // makes another machine's model or tool server usable here (#1884)
  '/api/fleet/machines/[machineId]/v1/models': 'protocol', // model relay; checks its own relay token (#1884)
  '/api/fleet/machines/[machineId]/v1/responses': 'protocol', // model relay; checks its own relay token (#1954)
  '/api/fleet/machines/[machineId]/v1/responses/[responseId]/cancel': 'protocol', // model relay; checks its own relay token (#1954)
  '/api/fleet/offers': 'protocol', // what this machine offers, for a linked machine with "read" (#1884)
  '/api/fleet/protocol/card': 'protocol', // public self-signed card
  '/api/fleet/protocol/inbox': 'protocol', // fleet signature
  '/api/fleet/protocol/pair': 'protocol', // invite proof
  '/api/fleet/protocol/reply': 'protocol', // fleet signature
  '/api/fleet/protocol/rpc': 'protocol', // fleet signature; runs over loopback with the link's scopes
  '/api/fleet/protocol/unlink': 'protocol', // fleet signature
  '/api/fleet/reach': 'admin', // lets other computers, Tailscale or a Cloudflare tunnel reach this FLUJO (#1894)
  '/api/fleet/reach/address': 'protocol', // the managing machine says where its provider reaches this one; checked first (#1894)
  '/api/fleet/reach/card': 'protocol', // a linked machine's new addresses, for a linked machine with "read" (#1894)
  '/api/fleet/receive/in-step': 'protocol', // a linked machine keeps this one in step with it; scopes are checked per item (#1892)
  '/api/fleet/receive': 'protocol', // a linked machine copies items here; scopes are checked per item (#1887)
  '/api/fleet/remove': 'protocol', // a linked machine with "manage" deletes something here; the fleet principal is checked (#1917)
  '/api/fleet/swarms/[swarmId]/action': 'admin', // pauses, resumes or stops a swarm here or on a linked machine (#1894)
  '/api/fleet/this': 'admin', // this machine's identity and name (#1883)
  '/api/flow': 'workspace',
  '/api/flow/[id]': 'workspace',
  '/api/flow/[id]/changes': 'workspace',
  '/api/flow/[id]/models': 'workspace',
  '/api/flow/[id]/tries': 'workspace',
  '/api/flow/[id]/use': 'workspace',
  '/api/flow/[id]/versions': 'workspace',
  '/api/flow/[id]/versions/[versionId]': 'workspace',
  '/api/flow/assist': 'workspace',
  '/api/flow/built-in': 'workspace',
  '/api/flow/compile': 'workspace',
  '/api/flow/generate': 'workspace',
  '/api/flow/generate/visual': 'workspace',
  '/api/flow/improve': 'workspace',
  '/api/flow/list': 'workspace',
  '/api/flow/model-agent': 'workspace',
  '/api/flow/prompt-renderer': 'workspace',
  '/api/flow/quick-chat': 'workspace',
  '/api/flow/repair': 'workspace',
  '/api/git': 'host', // runs git and build commands on the server
  '/api/harness': 'workspace',
  '/api/harness/[id]': 'workspace',
  '/api/harness/comparisons': 'workspace',
  '/api/harness/comparisons/[id]': 'workspace',
  '/api/harness/examples': 'workspace',
  '/api/harness/profiles': 'workspace',
  '/api/history': 'workspace', // who changed a shared item, and restoring an older version (#575)
  '/api/human-tasks': 'workspace',
  '/api/human-tasks/[requestId]': 'workspace',
  '/api/init': 'workspace',
  '/api/start-with-computer': 'admin', // whether FLUJO starts together with the computer it runs on
  '/api/keep-awake': 'admin', // whether the computer FLUJO runs on may fall asleep while agents work
  '/api/list-order': 'workspace', // in which order people put the agents, automations, apps and machines
  '/api/local-models/capability': 'workspace',
  '/api/local-models/connect': 'host', // adds a second name for a model on the server
  '/api/local-models/pull': 'host', // downloads a model onto the server
  '/api/local-models/suggest': 'workspace',
  '/api/mcp-registry': 'workspace',
  '/api/mcp-registry/spotlight': 'workspace',
  '/api/mcp/app-consent': 'workspace',
  '/api/mcp/app-sandbox': 'workspace',
  '/api/mcp/assistant': 'workspace',
  '/api/mcp/bundles': 'host', // unpacks an MCP bundle that then runs as a program on the server
  '/api/mcp/cancel': 'workspace',
  '/api/mcp/flujo/authoring': 'workspace',
  '/api/mcp/flujo/automation': 'workspace',
  '/api/mcp/flujo/flows': 'workspace',
  '/api/mcp/flujo/resources': 'workspace',
  '/api/mcp/flujo/resources/read': 'workspace',
  '/api/mcp/flujo/servers': 'workspace',
  '/api/mcp/flujo/skills': 'workspace',
  '/api/mcp/flujo/state': 'workspace',
  '/api/mcp/flujo/tools': 'workspace',
  '/api/mcp/installations': 'host', // downloads an app and runs what installs it on the server
  '/api/mcp/model-risk-assessment': 'workspace',
  '/api/mcp/oauth-capability': 'workspace',
  '/api/mcp/resolve': 'workspace',
  '/api/mcp/security-review': 'workspace',
  '/api/mcp/security-review/scanner': 'host', // builds the checking program with Docker on the server
  '/api/mcp/servers': 'workspace',
  '/api/mcp/servers/[name]': 'workspace',
  '/api/mcp/servers/[name]/events': 'workspace',
  '/api/mcp/servers/[name]/host-consent': 'host', // lets an MCP server run on the server outside a container
  '/api/mcp/servers/[name]/installation': 'workspace',
  '/api/mcp/servers/[name]/people': 'workspace', // only an admin may answer here
  '/api/mcp/servers/[name]/prompts': 'workspace',
  '/api/mcp/servers/[name]/prompts/get': 'workspace',
  '/api/mcp/servers/[name]/resources': 'workspace',
  '/api/mcp/servers/[name]/resources/read': 'workspace',
  '/api/mcp/servers/[name]/restart': 'workspace',
  '/api/mcp/servers/[name]/skills': 'workspace',
  '/api/mcp/servers/[name]/skills/approve': 'workspace',
  '/api/mcp/servers/[name]/skills/get': 'workspace',
  '/api/mcp/servers/[name]/skills/load': 'workspace',
  '/api/mcp/servers/[name]/status': 'workspace',
  '/api/mcp/servers/[name]/stdio-oauth/confirm': 'workspace',
  '/api/mcp/servers/[name]/stdio-oauth/start': 'workspace',
  '/api/mcp/servers/[name]/tools': 'workspace',
  '/api/mcp/servers/[name]/tools/[toolName]': 'workspace',
  '/api/mcp/servers/[name]/tools/[toolName]/stream': 'workspace',
  '/api/mcp/status': 'workspace',
  '/api/mcp/test-connection': 'workspace',
  '/api/mcp/test-connection/stream': 'workspace',
  '/api/mcp/usage': 'workspace',
  '/api/missing': 'workspace', // what was deleted although something still names it
  '/api/model': 'workspace',
  '/api/model/[id]': 'workspace',
  '/api/model/allowance': 'workspace',
  '/api/model/antigravity/sign-in': 'host', // starts agy on the server to sign it in to Google
  '/api/model/antigravity/sign-in/[attemptId]': 'host', // hands the pasted Google code to that agy, or stops it
  '/api/model/codex/sign-in': 'host', // starts Codex on the server to sign it in to ChatGPT
  '/api/model/codex/sign-in/[id]': 'host', // says how far that sign-in is, or ends it
  '/api/model/antigravity/sign-out': 'host', // starts agy on the server to sign it out of Google
  '/api/model/key': 'workspace', // asks the service whether it knows the key somebody typed
  '/api/model/provider': 'workspace',
  '/api/model/subscriptions': 'workspace', // the computer's own sign-ins are checked with mayUseComputerSignIn
  '/api/model/test': 'workspace',
  '/api/needs-you': 'workspace',
  '/api/needs-you/[id]': 'workspace',
  '/api/network-exposure': 'admin', // who may reach this installation
  '/api/oauth/callback': 'protocol', // OAuth state
  '/api/oauth/initiate': 'workspace',
  '/api/oauth/reset': 'workspace',
  '/api/operations/status': 'workspace',
  '/api/original-owner': 'host', // grants command and folder tools on the server
  '/api/owner/bootstrap': 'account', // first sign-in pairing
  '/api/owner/session': 'account', // sign in and sign out
  '/api/packages/build': 'workspace',
  '/api/packages/derive-secrets': 'workspace',
  '/api/packages/install': 'host', // clones and builds MCP servers on the server
  '/api/packages/install/changes': 'host',
  '/api/packages/install/status': 'workspace',
  '/api/packages/installed': 'workspace',
  '/api/packages/resolve': 'workspace',
  '/api/packages/scan-targets': 'workspace',
  '/api/packages/search': 'workspace',
  '/api/packages/uninstall': 'workspace',
  '/api/permissions': 'workspace', // what the signed-in person allowed for good; how often the computer asks is checked in the route
  '/api/persona-recovery': 'workspace',
  '/api/phones': 'account', // the signed-in person's own phones
  '/api/phones/[id]': 'account',
  '/api/phones/[id]/try': 'account',
  '/api/phones/here': 'account', // that the signed-in person uses FLUJO at this moment
  '/api/phones/way-in': 'account', // the addresses a phone opens FLUJO at
  '/api/planned-executions': 'workspace',
  '/api/planned-executions/[id]': 'workspace',
  '/api/planned-executions/[id]/run': 'workspace',
  '/api/planned-executions/[id]/runs': 'workspace',
  '/api/planned-executions/[id]/starts': 'workspace',
  '/api/planned-executions/[id]/worker-recovery': 'protocol', // worker bearer
  '/api/planned-executions/preview-schedule': 'workspace',
  '/api/planned-executions/reconcile': 'workspace',
  '/api/planned-executions/runs': 'workspace',
  '/api/projects': 'workspace', // everybody chooses among the project folders; every change and Git need host access (the route asks)
  '/api/reference-search/apps': 'workspace',
  '/api/reference-search/files': 'host', // searches server folders
  '/api/registry/auth': 'workspace',
  '/api/registry/auth/resend': 'workspace',
  '/api/registry/auth/reset': 'workspace',
  '/api/registry/feedback': 'workspace',
  '/api/registry/oauth/callback': 'protocol', // OAuth state
  '/api/registry/oauth/initiate': 'workspace',
  '/api/registry/packages': 'workspace',
  '/api/registry/publish': 'workspace',
  '/api/registry/settings': 'workspace',
  '/api/restore': 'workspace',
  '/api/runs/active': 'workspace',
  '/api/runtime-environment': 'admin', // launcher settings for the whole process
  '/api/setup/ai-cli': 'host', // installs AI command-line tools on the server
  '/api/snapshot/abort': 'protocol', // worker bearer
  '/api/snapshot/begin': 'protocol', // worker bearer
  '/api/snapshot/download': 'protocol', // worker bearer
  '/api/snapshot/finalize': 'protocol', // worker bearer
  '/api/snapshot/info': 'protocol', // worker bearer
  '/api/snapshot/status': 'protocol', // worker bearer
  '/api/snapshots': 'workspace',
  '/api/snapshots/cleanup': 'workspace',
  '/api/snapshots/open-folder': 'host', // opens a folder window on the server
  '/api/statistics': 'workspace',
  '/api/statistics/month': 'workspace', // the amount per month after which FLUJO tells the owner
  '/api/storage': 'workspace',
  '/api/storage-usage': 'workspace', // how much the workspace holds, and removing what belongs to no chat any more
  '/api/storage-status': 'workspace', // what could not be saved yet, for the notice on every page
  '/api/team-copy': 'workspace', // copy into another workspace without secrets; checks the target too (#575)
  '/api/telemetry/daily-active': 'admin', // installation-wide usage heartbeat
  '/api/telemetry/daily-active/notice': 'admin',
  '/api/tickets': 'workspace',
  '/api/tickets/[id]': 'workspace',
  '/api/trash': 'workspace',
  '/api/trash/[id]': 'workspace',
  '/api/trash/[id]/restore': 'workspace',
  '/api/tool-result-limit': 'workspace', // the workspace's tool result size limit (#1226)
  '/api/transcription': 'workspace',
  '/api/ultrateam': 'workspace', // a chat's teams of agents and their boards (#1706)
  '/api/ultrateam/[teamId]': 'workspace',
  '/api/ultrateam/[teamId]/events': 'workspace', // a team's whole board history, for its graph replay (#1870)
  '/api/ultrateam/[teamId]/members/[member]/board': 'protocol', // fleet principal: the machine a member runs on (#1889)
  '/api/ultrateam/models': 'workspace', // the AIs and efforts a member can use here or on a linked machine (#1889)
  '/api/ultrateam/remote/turn': 'protocol', // fleet principal: a linked machine runs its team member's turn here (#1889)
  '/api/ultrateam/settings': 'host', // outside team members run Claude Code or Codex on the server (#1706)
  '/api/update': 'admin', // updates the installation
  '/api/waves': 'workspace',
  '/api/uploads/[uploadId]': 'workspace', // parts of a file on its way into the selected workspace
  '/api/webhooks/[id]': 'protocol', // webhook secret
  '/api/webhooks/mcp/[id]': 'protocol', // signed MCP event
  '/api/websites': 'admin', // which other websites may use the AIs and agents of this FLUJO
  '/api/worker/status': 'protocol', // worker bearer
  '/api/workflow-commands': 'workspace', // workflows saved as chat commands (#1706)
  '/api/workspaces': 'account', // the own workspace list; rename and delete check the named workspace
  '/api/workspaces/deleted': 'account', // lists only what the person may bring back
  '/api/workspaces/deleted/[name]': 'account', // bringing back and deleting for good check the named workspace
  '/mcp-flows': 'workspace',
  '/mcp-proxy/[server]': 'workspace',
  '/v1/a2a': 'workspace', // A2A JSON-RPC 2.0 endpoint
  '/v1/a2a/card': 'workspace', // A2A Agent Card endpoint
  '/v1/chat/completions': 'workspace',
  '/v1/chat/conversation-chains': 'workspace',
  '/v1/chat/conversations': 'workspace',
  '/v1/chat/conversations/delete': 'workspace',
  '/v1/chat/conversations/filters': 'workspace',
  '/v1/chat/conversations/ids': 'workspace',
  '/v1/chat/conversations/list': 'workspace',
  '/v1/chat/conversations/marks': 'workspace',
  '/v1/chat/conversations/people': 'workspace',
  '/v1/chat/conversations/restore': 'workspace',
  '/v1/chat/conversations/search': 'workspace', // searches only the chats of the selected workspace
  '/v1/chat/conversations/[conversationId]': 'workspace',
  '/v1/chat/conversations/[conversationId]/breakpoints': 'workspace',
  '/v1/chat/conversations/[conversationId]/cancel': 'workspace',
  '/v1/chat/conversations/[conversationId]/compact': 'workspace',
  '/v1/chat/conversations/[conversationId]/debug/attach': 'workspace',
  '/v1/chat/conversations/[conversationId]/debug/continue': 'workspace',
  '/v1/chat/conversations/[conversationId]/debug/state': 'workspace',
  '/v1/chat/conversations/[conversationId]/debug/step': 'workspace',
  '/v1/chat/conversations/[conversationId]/disabled-messages': 'workspace',
  '/v1/chat/conversations/[conversationId]/edit-state': 'workspace',
  '/v1/chat/conversations/[conversationId]/events': 'workspace',
  '/v1/chat/conversations/[conversationId]/files': 'workspace', // the files the chat changed; brings them back
  '/v1/chat/conversations/[conversationId]/files/content': 'workspace', // only files the chat changed
  '/v1/chat/conversations/[conversationId]/flow': 'workspace',
  '/v1/chat/conversations/[conversationId]/fork': 'workspace',
  '/v1/chat/conversations/[conversationId]/goal': 'workspace',
  '/v1/chat/conversations/[conversationId]/helpers': 'workspace',
  '/v1/chat/conversations/[conversationId]/ultracode': 'workspace', // keeps workflows on for one chat (#1706)
  '/v1/chat/conversations/[conversationId]/workflows': 'workspace', // the chat's workflow runs; runs a saved workflow command (#1706)
  '/v1/chat/conversations/[conversationId]/workflows/[runId]': 'workspace', // a run's card: pause, continue, stop, helpers, save (#1706)
  '/v1/chat/conversations/[conversationId]/inject': 'workspace',
  '/v1/chat/conversations/[conversationId]/messages': 'workspace',
  '/v1/chat/conversations/[conversationId]/messages/[clientId]': 'workspace',
  '/v1/chat/conversations/[conversationId]/model-turns': 'workspace',
  '/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]': 'workspace',
  '/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]/media/[mediaId]': 'workspace',
  '/v1/chat/conversations/[conversationId]/open': 'workspace',
  '/v1/chat/conversations/[conversationId]/recovery': 'workspace',
  '/v1/chat/conversations/[conversationId]/resources': 'workspace',
  '/v1/chat/conversations/[conversationId]/resources/[resourceId]/content': 'workspace',
  '/v1/chat/conversations/[conversationId]/respond': 'workspace',
  '/v1/chat/conversations/[conversationId]/revert': 'workspace',
  '/v1/chat/conversations/[conversationId]/save-as-agent': 'workspace',
  '/v1/chat/conversations/[conversationId]/search': 'workspace',
  '/v1/chat/conversations/[conversationId]/setup': 'workspace',
  '/v1/chat/conversations/[conversationId]/stop': 'workspace',
  '/v1/chat/conversations/[conversationId]/truncate': 'workspace',
  '/v1/chat/conversations/[conversationId]/wire-preview': 'workspace',
  '/v1/chat/new-chat': 'workspace', // what the person's own next chat begins with
  '/v1/chat/events': 'workspace',
  '/v1/chat/stream': 'workspace',
  '/v1/flows/[flowRef]/readiness': 'workspace',
  '/v1/meetings': 'workspace',
  '/v1/meetings/consult': 'workspace',
  '/v1/meetings/[meetingId]': 'workspace',
  '/v1/meetings/[meetingId]/cancel': 'workspace',
  '/v1/meetings/[meetingId]/events': 'workspace',
  '/v1/meetings/[meetingId]/interventions': 'workspace',
  '/v1/meetings/[meetingId]/participants': 'workspace',
  '/v1/meetings/[meetingId]/private-notes': 'workspace',
  '/v1/meetings/[meetingId]/promote': 'workspace',
  '/v1/meetings/[meetingId]/resume': 'workspace',
  '/v1/meetings/[meetingId]/start': 'workspace',
  '/v1/meetings/[meetingId]/teams': 'workspace',
  '/v1/messages': 'workspace',
  '/v1/messages/count_tokens': 'workspace',
  '/v1/models': 'workspace',
  '/v1/models/[modelId]': 'workspace',
  '/v1/responses': 'workspace',
  '/v1/responses/[responseId]/cancel': 'workspace',
  '/v1/persona-drafts': 'workspace',
  '/v1/persona-drafts/[draftId]': 'workspace',
  '/v1/personas': 'workspace',
  '/v1/personas/[personaId]': 'workspace',
  '/v1/personas/[personaId]/app-grants': 'workspace',
  '/v1/personas/[personaId]/app-grants/[grantId]': 'workspace',
  '/v1/personas/[personaId]/app-grants/[grantId]/launch': 'workspace',
  '/v1/personas/[personaId]/behaviors/[behaviorId]/activate': 'workspace',
  '/v1/personas/[personaId]/composition': 'workspace',
  '/v1/personas/[personaId]/composition/behaviors': 'workspace',
  '/v1/personas/[personaId]/composition/copy': 'workspace',
  '/v1/personas/[personaId]/core/reconcile': 'workspace',
  '/v1/personas/[personaId]/duplicate': 'workspace',
  '/v1/personas/[personaId]/deletion-preview': 'workspace',
  '/v1/personas/[personaId]/execution-preview': 'workspace',
  '/v1/personas/[personaId]/export': 'workspace',
  '/v1/personas/[personaId]/export-preview': 'workspace',
  '/v1/personas/[personaId]/goal-admissions/[admissionKey]': 'workspace',
  '/v1/personas/[personaId]/history': 'workspace',
  '/v1/personas/[personaId]/history/[key]': 'workspace',
  '/v1/personas/[personaId]/improvements': 'workspace',
  '/v1/personas/[personaId]/improvements/[proposalId]/apply': 'workspace',
  '/v1/personas/[personaId]/improvements/[proposalId]/promote': 'workspace',
  '/v1/personas/[personaId]/improvements/[proposalId]/reject': 'workspace',
  '/v1/personas/[personaId]/improvements/[proposalId]/undo': 'workspace',
  '/v1/personas/[personaId]/memories': 'workspace',
  '/v1/personas/[personaId]/memories/[memoryId]': 'workspace',
  '/v1/personas/[personaId]/memories/[memoryId]/activate': 'workspace',
  '/v1/personas/[personaId]/memories/[memoryId]/correct': 'workspace',
  '/v1/personas/[personaId]/memories/[memoryId]/pin': 'workspace',
  '/v1/personas/[personaId]/memories/[memoryId]/resolve-conflict': 'workspace',
  '/v1/personas/[personaId]/memories/[memoryId]/restore': 'workspace',
  '/v1/personas/[personaId]/memories/copies': 'workspace',
  '/v1/personas/[personaId]/notes': 'workspace',
  '/v1/personas/[personaId]/page': 'workspace',
  '/v1/personas/[personaId]/runtime-recovery': 'workspace',
  '/v1/personas/[personaId]/storage-stats': 'workspace',
  '/v1/personas/[personaId]/versions': 'workspace',
  '/v1/personas/[personaId]/work-items': 'workspace',
  '/v1/personas/[personaId]/work-items/[workItemId]': 'workspace',
  '/v1/personas/[personaId]/work-items/[workItemId]/assign': 'workspace',
  '/v1/personas/[personaId]/work-items/[workItemId]/control': 'workspace',
  '/v1/personas/[personaId]/work-items/[workItemId]/runtime': 'workspace',
  '/v1/personas/[personaId]/work-items/[workItemId]/source': 'workspace',
  '/v1/personas/[personaId]/work-items/promote-todo': 'workspace',
  '/v1/personas/memory-settings': 'workspace',
  '/v1/personas/overview': 'workspace',
  '/v1/personas/readiness': 'workspace',
  '/v1/personas/settings-options': 'workspace',
  '/v1/personas/summary': 'workspace',
  '/v1/roles': 'workspace',
  '/v1/roles/[roleId]': 'workspace',
  '/v1/roles/[roleId]/duplicate': 'workspace',
  '/v1/roles/[roleId]/impact': 'workspace',
  '/v1/roles/[roleId]/restore': 'workspace',
  '/v1/roles/[roleId]/rollback': 'workspace',
  '/v1/roles/[roleId]/versions': 'workspace',
  '/v1/tasks/[taskId]': 'workspace',
  '/v1/[[...path]]': 'workspace',
} as const satisfies Record<string, RouteKind>);

export type RoutePattern = keyof typeof ROUTE_CAPABILITIES;

/** Account routes that must work while signed out, because they are how one signs in. */
export const SIGNED_OUT_ROUTES: ReadonlySet<RoutePattern> = new Set<RoutePattern>([
  '/api/accounts/session',
  '/api/owner/bootstrap',
  '/api/owner/session',
]);

/**
 * Workspace routes that manage the workspace as a whole: whole-workspace backup
 * and restore, moving its keys, and how much may be spent in it. Every method except GET/HEAD/OPTIONS needs
 * the workspace `admin` action (personal owner, team owner or admin), not just
 * `edit`.
 */
export const WORKSPACE_ADMIN_ROUTES: ReadonlySet<RoutePattern> = new Set<RoutePattern>([
  '/api/backup',
  '/api/backups',
  '/api/backups/[backupId]',
  '/api/credential-migration',
  '/api/credential-transfer',
  '/api/credential-transfer/restore',
  '/api/restore',
  '/api/statistics/month',
]);

/**
 * Workspace routes that keep only something of the person who asks, such as
 * what they have read or keep on the dashboard. Whoever may look at the workspace may use every method.
 */
export const OWN_THINGS_ROUTES: ReadonlySet<RoutePattern> = new Set<RoutePattern>([
  '/api/dashboard',
  '/v1/chat/conversations/marks',
]);

/**
 * Workspace `admin` steps that a route can only tell apart from its body or
 * query. The route handler asks `decideWorkspaceAccess(..., 'admin', ...)`
 * before doing them (#574). Everything else in these routes keeps its normal
 * action, so team members can still unlock, check status and save secrets.
 */
// The handlers call `workspaceAdminStepRefused` (accounts/workspaceAdminStep.ts); `teamMatrix.test.ts` checks each step.
export const WORKSPACE_ADMIN_STEPS: ReadonlyArray<{ readonly route: RoutePattern; readonly step: string }> = Object.freeze([
  { route: '/api/backups', step: 'GET (lists the backups, with what they left out)' },
  { route: '/api/backups/[backupId]/file', step: 'GET (the backup holds everything of the workspace)' },
  { route: '/api/encryption/secure', step: 'POST with action initialize or change_password (sets the workspace password; initialize_default never replaces a setup and stays open)' },
  { route: '/api/env', step: 'GET with includeSecrets=true (shows stored secrets in plain text)' },
  { route: '/api/env/places', step: 'PUT (says that a shared value may go to a new place)' },
  { route: '/api/storage', step: 'POST and DELETE of the settings when that changes folder access, model access or network access (settingsReach.ts); every other setting stays open to editors' },
  { route: '/api/workspaces', step: 'PATCH and DELETE (rename or delete the named workspace)' },
  { route: '/api/workspaces/deleted/[name]', step: 'POST and DELETE (bring the named workspace back, or remove it for good)' },
]);

function actionOn(pattern: RoutePattern, method: string): WorkspaceAction {
  const action = workspaceActionForMethod(method);
  if (action === 'read' || OWN_THINGS_ROUTES.has(pattern)) return 'read';
  return WORKSPACE_ADMIN_ROUTES.has(pattern) ? 'admin' : action;
}

export interface RouteCapability {
  readonly pattern: RoutePattern;
  readonly kind: RouteKind;
  /** What the request does to the selected workspace (only meaningful for `workspace` and `host`). */
  readonly workspaceAction: WorkspaceAction;
  readonly signedOutAllowed: boolean;
}

interface CompiledPattern {
  readonly pattern: RoutePattern;
  readonly segments: readonly string[];
}

const DYNAMIC_SEGMENT = /^\[[A-Za-z][A-Za-z0-9]*\]$/;
const OPTIONAL_CATCH_ALL_SEGMENT = /^\[\[\.\.\.[A-Za-z][A-Za-z0-9]*\]\]$/;

const COMPILED: readonly CompiledPattern[] = (Object.keys(ROUTE_CAPABILITIES) as RoutePattern[])
  .map(pattern => ({ pattern, segments: pattern.split('/').slice(1) }));

function matches(candidate: CompiledPattern, segments: readonly string[]): boolean {
  const catchAll = candidate.segments.findIndex(segment => OPTIONAL_CATCH_ALL_SEGMENT.test(segment));
  if (catchAll >= 0) {
    return catchAll === candidate.segments.length - 1
      && segments.length >= catchAll
      && candidate.segments.slice(0, catchAll)
        .every((segment, index) => DYNAMIC_SEGMENT.test(segment) || segment === segments[index]);
  }
  return candidate.segments.length === segments.length
    && candidate.segments.every((segment, index) => DYNAMIC_SEGMENT.test(segment) || segment === segments[index]);
}

function segmentSpecificity(segment: string | undefined): number {
  if (segment === undefined || OPTIONAL_CATCH_ALL_SEGMENT.test(segment)) return 0;
  return DYNAMIC_SEGMENT.test(segment) ? 1 : 2;
}

/** Like Next.js: fixed names beat `[param]`, which beats an optional catch-all. */
function moreSpecific(first: CompiledPattern, second: CompiledPattern): CompiledPattern {
  const length = Math.max(first.segments.length, second.segments.length);
  for (let index = 0; index < length; index++) {
    const a = segmentSpecificity(first.segments[index]);
    const b = segmentSpecificity(second.segments[index]);
    if (a !== b) return a > b ? first : second;
  }
  return first;
}

/** The route pattern a request path belongs to, or `undefined` when no route matches. */
export function routePatternFor(pathname: string): RoutePattern | undefined {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const segments = trimmed.split('/').slice(1);
  if (segments.some(segment => segment === '')) return undefined;
  let best: CompiledPattern | undefined;
  for (const candidate of COMPILED) {
    if (matches(candidate, segments)) best = best ? moreSpecific(best, candidate) : candidate;
  }
  return best?.pattern;
}

/**
 * What a request needs. `undefined` for a path with no route: callers treat it
 * as `admin` (see `decideRouteAccess`), so a route added without a line here is
 * closed to non-admins rather than open to everyone.
 */
export function routeCapabilityFor(pathname: string, method: string): RouteCapability | undefined {
  const pattern = routePatternFor(pathname);
  if (!pattern) return undefined;
  return Object.freeze({
    pattern,
    kind: ROUTE_CAPABILITIES[pattern],
    workspaceAction: actionOn(pattern, method),
    signedOutAllowed: SIGNED_OUT_ROUTES.has(pattern),
  });
}
