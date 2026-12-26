// A chat keeps a copy of its agent, and that copy knows the apps by name. Apps get other names; the copy follows them.
import { currentAppNames, namesChangedAt } from '@/backend/services/mcp/appNames';
import { personaCoreAppNodeId } from '@/backend/services/enduringAgents/personaCoreAppIdentity';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { isSame } from '@/shared/utils/mergeChanges';
import { createLogger } from '@/utils/logger';
import { appsNamedInSettings, settingsWithAppNames } from '@/utils/shared/appNamesInAgent';
import { getConversationStates } from './conversationStateRegistry';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/appNamesInChat');

type ChatWithApps = Partial<Pick<SharedState,
  'flowSnapshot' | 'chosen' | 'nextSetup' | 'personaCoreAppRefs' | 'personaAttribution' | 'toolNameMap' | 'learnedTools' | 'appNamesAt' | 'updatedAt'>>;
type Names = ReadonlyMap<string, string>;
interface NamesApp { id?: string; properties?: Record<string, unknown> }

const settingsOf = (node: FlowNode): Record<string, unknown> => node.data?.properties ?? {};

/** An app that a run gave to a step. The node of one that belongs to an agent with memory is called after the app. */
function givenAsNow(app: NamesApp, names: Names): NamesApp {
  const before = app.properties?.boundServer as string;
  const now = names.get(before);
  return now && app.id === personaCoreAppNodeId(before) ? { ...app, id: personaCoreAppNodeId(now) } : app;
}

/** `inCopy` keeps what a fixed revision of an agent with memory says, so that it can still be told from a changed one. */
function stepAsNow(node: FlowNode, names: Names, isFixed: boolean): FlowNode {
  const { inCopy, ...settings } = settingsOf(node);
  if (!appsNamedInSettings(settings).some((name) => names.has(name))) return node;
  const { mcpNodes: given, ...before } = settings;
  const now: typeof before = settingsWithAppNames(before, names);
  const changed = Object.fromEntries(Object.entries(before).filter(([setting, value]) => !isSame(value, now[setting])));
  if (Array.isArray(given)) now.mcpNodes = settingsWithAppNames(given.map((app) => givenAsNow(app, names)), names);
  if (isFixed) now.inCopy = { ...changed, ...inCopy as typeof before | undefined };
  return { ...node, data: { ...node.data, properties: now } };
}

/** The agent with the names its apps have now. `isFixed`: it is a revision whose content is checked. */
function withAppNames(agent: Flow, names: Names, isFixed = false): Flow {
  const { executionDependencies: parts } = agent;
  return {
    ...agent,
    nodes: agent.nodes.map((node) => stepAsNow(node, names, isFixed)),
    ...(parts ? { executionDependencies: { ...parts, flows: parts.flows.map((part) => ({ ...part, flowSnapshot: withAppNames(part.flowSnapshot, names, isFixed) })) } } : {}),
  };
}

const appsInAgent = ({ nodes }: Flow): string[] => nodes.flatMap((node) => {
  const { inCopy: _inCopy, ...settings } = settingsOf(node);
  return appsNamedInSettings(settings);
});

const appsNamedBy = (agent: Flow | undefined): string[] => agent
  ? [agent, ...agent.executionDependencies?.flows.map(({ flowSnapshot }) => flowSnapshot) ?? []].flatMap(appsInAgent)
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

/** Gives a chat the names its apps have now, as far as they changed since it had the right ones. Answers the same chat, and the same each time until an app gets another name. */
export async function followAppNames<Chat>(saved: Chat): Promise<Chat> {
  const chat = saved as ChatWithApps | null | undefined;
  if (!chat) return saved;
  chat.appNamesAt ??= chat.updatedAt ?? 0;
  try {
    const changedAt = await namesChangedAt();
    const names = await currentAppNames(appsNamedIn(chat), chat.appNamesAt);
    if (names.size > 0) putAppNames(chat, names);
    chat.appNamesAt = Math.max(chat.appNamesAt, changedAt + 1);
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
