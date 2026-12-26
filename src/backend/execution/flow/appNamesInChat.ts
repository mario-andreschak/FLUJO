// A chat keeps a copy of its agent, and that copy knows the apps by name. Apps get other names; the copy follows them.
import { currentAppNames } from '@/backend/services/mcp/appNames';
import { personaCoreAppNodeId } from '@/backend/services/enduringAgents/personaCoreAppIdentity';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { createLogger } from '@/utils/logger';
import { appsOfStep } from '@/utils/shared/whereUsed';
import { getConversationStates } from './conversationStateRegistry';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/appNamesInChat');

type ChatWithApps = Partial<Pick<SharedState,
  'flowSnapshot' | 'chosen' | 'nextSetup' | 'personaCoreAppRefs' | 'personaAttribution' | 'toolNameMap' | 'learnedTools' | 'appNamesAt' | 'updatedAt'>>;
type Names = ReadonlyMap<string, string>;
interface NamesApp { id?: string; properties?: Record<string, unknown> }

/** `boundServerInCopy` keeps what a fixed revision of an agent with memory says, so that it can still be told from a changed one. */
function boundAsNow(properties: Record<string, unknown> | undefined, names: Names, isFixed: boolean) {
  const before = properties?.boundServer;
  const now = typeof before === 'string' ? names.get(before) : undefined;
  if (!now) return properties;
  return { ...properties, boundServer: now, ...(isFixed ? { boundServerInCopy: properties?.boundServerInCopy ?? before } : {}) };
}

function givenAsNow(app: NamesApp, names: Names): NamesApp {
  const before = app.properties?.boundServer as string;
  const now = names.get(before);
  if (!now) return app;
  return { ...app, ...(app.id === personaCoreAppNodeId(before) ? { id: personaCoreAppNodeId(now) } : {}), properties: { ...app.properties, boundServer: now } };
}

/** The agent with the names its apps have now. `isFixed`: it is a revision whose content is checked. */
function withAppNames(agent: Flow, names: Names, isFixed = false): Flow {
  const inStep = (node: FlowNode): FlowNode => {
    if (!appsOfStep(node).some((name) => names.has(name))) return node;
    const properties = boundAsNow(node.data.properties, names, isFixed);
    const given = properties?.mcpNodes;
    return { ...node, data: { ...node.data, properties: { ...properties, ...(Array.isArray(given) ? { mcpNodes: given.map((app) => givenAsNow(app, names)) } : {}) } } };
  };
  const { executionDependencies: parts } = agent;
  return {
    ...agent,
    nodes: agent.nodes.map(inStep),
    ...(parts ? { executionDependencies: { ...parts, flows: parts.flows.map((part) => ({ ...part, flowSnapshot: withAppNames(part.flowSnapshot, names, isFixed) })) } } : {}),
  };
}

const appsNamedBy = (agent: Flow | undefined): string[] => agent
  ? [agent, ...agent.executionDependencies?.flows.map(({ flowSnapshot }) => flowSnapshot) ?? []].flatMap(({ nodes }) => nodes.flatMap(appsOfStep))
  : [];

/** A revision of an agent with memory from that time, with the names its apps have now. */
export async function revisionWithAppNames({ flowSnapshot, createdAt }: { flowSnapshot: Flow; createdAt: number }): Promise<Flow> {
  return withAppNames(structuredClone(flowSnapshot), await currentAppNames(appsNamedBy(flowSnapshot), createdAt), true);
}

const appsNamedIn = (chat: ChatWithApps): string[] => [
  ...appsNamedBy(chat.flowSnapshot),
  ...appsNamedBy(chat.nextSetup?.fields.flowSnapshot),
  ...[chat.chosen, chat.nextSetup?.fields.chosen].flatMap((chosen) => chosen?.apps?.map(({ server }) => server) ?? []),
  ...chat.personaCoreAppRefs ?? [],
  ...[...Object.values(chat.toolNameMap ?? {}), ...chat.learnedTools ?? []].map(({ server }) => server),
];

function putAppNames(chat: ChatWithApps, names: Names): void {
  for (const setup of [chat, ...(chat.nextSetup ? [chat.nextSetup.fields] : [])]) {
    if (setup.flowSnapshot) setup.flowSnapshot = withAppNames(setup.flowSnapshot, names, Boolean(chat.personaAttribution));
    if (setup.chosen?.apps) setup.chosen = { ...setup.chosen, apps: setup.chosen.apps.map((app) => ({ ...app, server: names.get(app.server) ?? app.server })) };
  }
  for (const tool of [...Object.values(chat.toolNameMap ?? {}), ...chat.learnedTools ?? []]) tool.server = names.get(tool.server) ?? tool.server;
  const given = chat.personaCoreAppRefs;
  given?.splice(0, given.length, ...given.map((name) => names.get(name) ?? name));
}

/** Gives a chat the names its apps have now, as far as they changed since it had the right ones. Answers the same chat. */
export async function followAppNames<Chat>(saved: Chat): Promise<Chat> {
  const chat = saved as ChatWithApps | null | undefined;
  if (!chat) return saved;
  const now = Date.now();
  chat.appNamesAt ??= chat.updatedAt ?? 0;
  try {
    const names = await currentAppNames(appsNamedIn(chat), chat.appNamesAt);
    if (names.size > 0) putAppNames(chat, names);
    chat.appNamesAt = now;
  } catch (error) {
    log.warn('The new names of apps cannot be read now; the chat gets them the next time', error);
  }
  return saved;
}

/** The chats in memory know an app by its new name at once. An app they get later by the old name is another one. */
export function renameAppInChats(from: string, to: string): void {
  const names = new Map([[from, to]]);
  for (const chat of getConversationStates().values()) {
    if (appsNamedIn(chat).includes(from)) putAppNames(chat, names);
    chat.appNamesAt = Date.now();
  }
}
