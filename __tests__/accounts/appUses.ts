import type { MCPService } from '@/backend/services/mcp';

type Use = (service: MCPService, app: string) => Promise<unknown>;

const event = { name: 'changed', arguments: {} };

/** Every way through the MCP service to what an app does or reads for somebody. */
export const ASKING: Readonly<Record<string, Use>> = {
  acquireServerLease: (service, app) => service.acquireServerLease(app),
  callTool: (service, app) => service.callTool(app, 'run', {}),
  callToolFromApp: (service, app) => service.callTool(app, 'run', {}, undefined, undefined, undefined, undefined, 'app'),
  readResource: (service, app) => service.readResource(app, 'file:///diary.txt'),
  listServerResources: (service, app) => service.listServerResources(app),
  listServerResourceTemplates: (service, app) => service.listServerResourceTemplates(app),
  listServerPrompts: (service, app) => service.listServerPrompts(app),
  getPrompt: (service, app) => service.getPrompt(app, 'greet', {}),
  listServerEvents: (service, app) => service.listServerEvents(app),
  subscribeServerEvent: (service, app) => service.subscribeServerEvent(app, { ...event, url: 'http://localhost/', secret: 'secret', ttlMs: 1_000, cursor: null }),
  unsubscribeServerEvent: (service, app) => service.unsubscribeServerEvent(app, { ...event, url: 'http://localhost/' }),
  openServerEventStream: (service, app) => service.openServerEventStream(app, { ...event, cursor: null }, {} as never),
  pollServerEvent: (service, app) => service.pollServerEvent(app, { ...event, cursor: null, maxEvents: 1 }),
  connectClaudeChannel: (service, app) => service.connectClaudeChannel(app),
};

const SETUP = 'changes how the app is set up; launchChangeRefused asks for host access when it changes what starts';
const STATE = 'answers what FLUJO knows about the app and asks the app for nothing';
const STARTS = 'starts, stops or keeps the app; assertMayStartApp asks before a program starts, and each use of it asks again';
const SKILLS = 'reads the instructions the app comes with, never files of the computer';
const SIGN_IN = 'signs the app in; what it may do afterwards is asked at each use';

/** The other methods that take an app, and why they need no question. */
export const REVIEWED: Readonly<Record<string, string>> = {
  readResourceFromApp: 'the view of an app reads through readResource, or through callTool',
  getResourceListVersion: STATE,
  subscribeToResource: 'follows a file that readResource has just read; the app only says that it changed',
  getClientGeneration: STATE, setToolSchemaHash: STATE, getToolSchemaHash: STATE, getClient: STATE, isServerDisabled: STATE,
  getServerShutdownReceipt: STATE, isMcpAppAccessEnabled: STATE, getServerStatus: STATE, getServerProxyCapabilities: STATE,
  connectServer: STARTS, disconnectServer: STARTS, pinServer: STARTS, unpinServer: STARTS, forceReconnect: STARTS,
  setNodeRoots: SETUP, notifyRootsChanged: SETUP, updateServerConfig: SETUP, deleteServerConfig: SETUP,
  listServerTools: 'shows which tools there are, so an agent can go on without them',
  getExternalAuthorizationStatus: SIGN_IN, prepareExternalAuthorization: SIGN_IN, confirmExternalAuthorization: SIGN_IN,
  declineExternalAuthorization: SIGN_IN, cancelExternalAuthorization: SIGN_IN,
  getServerSkillsCapability: SKILLS, listServerSkills: SKILLS, getServerSkill: SKILLS, readServerSkillDirectory: SKILLS,
  readVerifiedSkillResource: SKILLS, loadVerifiedSkill: SKILLS,
};
