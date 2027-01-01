import type { Places, PlacesOf } from '@/frontend/components/shared/setup/savedFields';
import type { MCPProgramHttpEndpoint, MCPSamplingPolicy, MCPServerConfig } from '@/shared/types/mcp';

const PROGRAM_ANSWERS_AT: PlacesOf<MCPProgramHttpEndpoint> = {
  url: { as: 'words', label: 'setup.app.answersAt', help: 'setup.app.answersAt.help' },
  type: { as: 'choice', label: 'setup.app.answersAs', options: { streamable: 'apps.way.streamable', sse: 'apps.way.sse' } },
  headers: { as: 'data', label: 'setup.app.answersWith' },
};

const SAMPLING: PlacesOf<MCPSamplingPolicy> = {
  enabled: 'own',
  modelId: 'own',
  maxCallsPerMinute: 'own',
  maxTokens: { as: 'number', label: 'setup.app.aiMaxTokens' },
};

/** Options of the programs behind FLUJO that share the type of a saved app, but are no settings of it. */
type OnlyInPrograms = 'authProvider' | 'eventSourceInit' | 'fetch' | 'maxBufferSize' | 'redirectPolicy' | 'requestInit' | 'reconnectionOptions' | 'reconnectionScheduler' | 'sessionId' | 'stderr';

export const appFields = (way: MCPServerConfig['transport']): Places => ({
  name: 'own',
  env: 'own',
  headers: 'own',
  transport: 'own',
  command: 'own',
  args: 'own',
  rootPath: 'own',
  serverUrl: 'own',
  websocketUrl: 'own',
  oauthClientId: 'own',
  oauthIssuer: 'own',
  exposeAsMcpServer: 'own',
  alwaysOn: 'own',
  enableMcpApps: 'own',
  enableMcpSkills: 'own',
  runtimeHomeMode: 'own',
  roots: 'own',
  toolParameterPresets: 'own',
  _installCommand: 'own',
  _buildCommand: 'own',
  elicitation: { inside: { enabled: 'own' } },
  sampling: { inside: SAMPLING, isOffered: true },
  disabled: { as: 'yesNo', label: 'setup.app.disabled' },
  maxConcurrency: { as: 'number', label: 'setup.app.atOnce', help: 'setup.app.atOnce.help' },
  requiredValues: { as: 'lines', label: 'setup.app.needs', help: 'setup.app.needs.help' },
  http: way === 'stdio' ? { inside: PROGRAM_ANSWERS_AT, isOffered: true } : { inside: PROGRAM_ANSWERS_AT },
  cwd: way === 'stdio' ? { as: 'words', label: 'setup.app.startsIn' } : 'own',
  oauthScopes: way === 'streamable' ? { as: 'lines', label: 'setup.app.scopes' } : 'own',
  launch: way === 'stdio' ? 'own' : { as: 'data', label: 'setup.app.byHand' },
  hostPathAccess: { as: 'data', label: 'setup.app.folders' },
  isolation: { as: 'data', label: 'setup.app.isolation' },
  trustedHost: { as: 'data', label: 'setup.app.trusted' },
  source: { as: 'data', label: 'setup.app.source' },
  icons: { as: 'data', label: 'setup.app.icons' },
  folder: { as: 'words', label: 'setup.folder' },
  favorite: { as: 'yesNo', label: 'setup.favorite' },
  oauthClientSecret: 'secret',
  oauthClientMetadata: 'secret',
  oauthClientInformation: 'secret',
  oauthTokens: 'secret',
  oauthCodeVerifier: 'secret',
  oauthState: 'secret',
  oauthStateWorkspace: 'secret',
  oauthStateCreatedAt: 'secret',
  oauthStateDiscovery: 'secret',
  authorizationUrl: 'secret',
  shownName: 'kept',
  givenName: 'kept',
  formerNames: 'kept',
  nameSince: 'kept',
  fleet: 'kept',
  installedByItself: 'kept',
} satisfies Omit<PlacesOf<MCPServerConfig>, OnlyInPrograms>);
