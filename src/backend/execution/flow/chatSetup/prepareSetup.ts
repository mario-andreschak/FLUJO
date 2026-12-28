import { isDeepStrictEqual } from 'node:util';
import { getPersona, getPersonaDeletionTombstone } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow/index';
import { buildQuickChatFlow } from '@/backend/services/flow/quickChat';
import { mcpService } from '@/backend/services/mcp';
import { appCalled } from '@/backend/services/mcp/appNames';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import { modelService } from '@/backend/services/model';
import { isQuickChatEnabled, QUICK_CHAT_DISABLED_CODE, QUICK_CHAT_DISABLED_MESSAGE } from '@/backend/services/workspace/modelAccess';
import type { ChatSetup } from '@/shared/types/chatPage';
import { BehaviorSlotKeySchema } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { isFleetModel } from '@/shared/fleetModels';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import { isQuickChatFlowId, QUICK_CHAT_DISCOVERY_TOOLS, quickChatFlowId, withQuickChatModel } from '@/utils/shared/quickChat';
import { savedLevel } from '../approvalSetting';
import type { SharedState } from '../types';
import { agentVersionOf, appsOfAgent, withAdditions, withoutAdditions } from './agentCopy';
import { orNone, overridesOf } from './options';
import { followsSavedAgent, MAIN_ROLE, memoryAgentOf, setupOfChat } from './setupOfChat';
import { partToTry } from './partToTry';
import { answererIsMissing, ChatSetupError, memoryAgentIsDeleted, type ChosenForChat, type SetupFields } from './types';

type Apps = ChatSetup['apps'];
type Chat = Readonly<SharedState>;

export interface PrepareOptions {
  /** The chat keeps no version of its agent, but takes the newest for every answer. */
  followsAgent?: boolean;
}

/**
 * The apps a chat gets and the names of their tools. An app that does not answer right now keeps the tools the chat had
 * of it. One the chat gets anew has to be there, unless its agent has some of its tools or it is on another computer that
 * is away: it comes with all its tools once it answers. An app that was disconnected since falls away.
 */
async function appsForChat(wanted: Apps, chat: Chat): Promise<{ apps: Apps; tools: Record<string, string[] | undefined> }> {
  if (wanted.length === 0) return { apps: [], tools: {} };
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw new ChatSetupError(configs.error ?? 'Could not load the connected apps. Try again.', 503);
  const resolvedWanted: Apps = [];
  for (const entry of wanted) {
    const server = appCalled(configs, entry.server)?.name ?? entry.server;
    if (!resolvedWanted.some((other) => other.server === server)) {
      resolvedWanted.push(server === entry.server ? entry : { ...entry, server });
    }
  }
  const connected = new Set(configs.filter(({ disabled }) => !disabled).map(({ name }) => name));
  const inCopy = new Map((chat.flowSnapshot ? appsOfAgent(chat.flowSnapshot) : []).map(({ server, tools }) => [server, tools]));
  const had = new Set([...inCopy.keys(), ...(chat.chosen?.apps ?? []).map(({ server }) => server)]);
  const lost = resolvedWanted.find(({ server }) => !connected.has(server) && !had.has(server));
  if (lost) throw new ChatSetupError(`The app "${lost.server}" is not connected here.`, 404, 'app_missing', { name: lost.server });
  const apps = resolvedWanted.filter(({ server }) => connected.has(server));
  const tools: Record<string, string[] | undefined> = {};
  await Promise.all(apps.map(async ({ server, tools: picked }) => {
    const isAway = async () => Boolean((await mcpService.getServerStatus(server)).away);
    const listed = picked || await isAway() ? undefined : await mcpService.listServerTools(server);
    const hadAll = chat.chosen?.apps?.some(app => app.server === server && !app.tools);
    if (picked || (listed && !listed.error)) tools[server] = picked ?? listed!.tools.map(({ name }) => name);
    else if (hadAll && inCopy.has(server)) tools[server] = inCopy.get(server);
    else if (inCopy.has(server) || await isAway()) tools[server] = undefined;
    else if (!had.has(server)) throw new ChatSetupError(`The app "${server}" does not answer: ${listed?.error}`, 503, 'app_not_reached', { name: server });
  }));
  return { apps, tools };
}

/** Messages name the step they came from, so the steps of a chat keep their ids when it is set up anew. */
function withStepsOf(before: Flow, flow: Flow): Flow {
  let text = JSON.stringify(flow);
  for (const type of ['start', 'process', 'finish']) {
    const [was, is] = [before, flow].map(({ nodes }) => nodes.find(node => node.type === type)?.id);
    if (was && is) text = text.replaceAll(is, was);
  }
  return JSON.parse(text) as Flow;
}

async function withAi(conversationId: string, chat: Chat, now: ChatSetup, wanted: ChatSetup): Promise<SetupFields> {
  const models = await modelService.loadModels();
  const find = (id: string) => models.find(model => model.id === id);
  const model = find(wanted.answerer.id);
  const copy = isQuickChatFlowId(chat.flowId) && !memoryAgentOf(chat) ? chat.flowSnapshot : undefined;
  const isSame = copy !== undefined && now.answerer.id === wanted.answerer.id;
  if (!model && !isSame) throw new ChatSetupError(`Unknown AI "${wanted.answerer.name || wanted.answerer.id}".`, 404, 'answerer_missing');
  const canUseApps = (id: string) => {
    const known = find(id);
    return known && [isFleetModel(known), materializeFallbackPolicy(known, models).supportsTools !== false];
  };
  const keepsCopy = copy !== undefined
    && !wanted.apps.some((app) => !app.tools)
    && isDeepStrictEqual([now.instructions, now.apps], [wanted.instructions, wanted.apps])
    && (isSame || isDeepStrictEqual(canUseApps(now.answerer.id), canUseApps(wanted.answerer.id)));

  if (!isSame && !await isQuickChatEnabled()) throw new ChatSetupError(QUICK_CHAT_DISABLED_MESSAGE, 403, QUICK_CHAT_DISABLED_CODE);

  const aiToAsk = () => {
    const answers = model ?? standInModel(models);
    if (!answers) throw answererIsMissing('ai');
    return answers;
  };
  let flowSnapshot = copy;
  let { apps } = wanted;
  if (!keepsCopy) {
    const answers = aiToAsk();
    const given = await appsForChat(wanted.apps, chat);
    const { tools } = given;
    apps = given.apps;
    const usesApps = materializeFallbackPolicy(answers, models).supportsTools !== false;
    const built = await buildQuickChatFlow({
      conversationId,
      modelId: answers.id,
      ...(wanted.instructions ? { systemPrompt: wanted.instructions } : {}),
      servers: usesApps ? Object.entries(tools).map(([name, enabledTools]) => ({ name, enabledTools })) : [],
    }, { tools, isDiscoveryOptional: true });
    if (!built.success) throw new ChatSetupError(built.error, built.statusCode);
    const flow = withQuickChatModel(built.flow, wanted.answerer.id);
    flowSnapshot = copy ? withStepsOf(copy, flow) : flow;
  } else if (!isSame) {
    flowSnapshot = withQuickChatModel(copy, wanted.answerer.id);
  }
  return {
    flowId: quickChatFlowId(conversationId),
    flowSnapshot,
    modelOverrides: !model && isDeepStrictEqual(now.options, wanted.options)
      ? chat.modelOverrides
      : overridesOf(wanted.options, aiToAsk(), models),
    chosen: apps.length > 0 ? { apps } : undefined,
  };
}

async function withAgent(chat: Chat, wanted: ChatSetup, { followsAgent = false }: PrepareOptions): Promise<SetupFields> {
  const { id, version } = wanted.answerer;
  const isSame = !memoryAgentOf(chat) && chat.flowId === id;
  const kept = isSame && chat.flowSnapshot ? withoutAdditions(chat.flowSnapshot, chat.chosen) : undefined;
  const wholeAgent = kept && version ? null : await flowService.getFlow(id);
  const saved = wholeAgent && partToTry(wholeAgent, wanted.options);
  const agent = saved ?? kept;
  if (!agent && !isSame) throw new ChatSetupError(`The agent "${wanted.answerer.name || id}" is gone.`, 404, 'answerer_missing');
  const { startAt, alone } = wanted.options ?? {};
  const { apps, tools } = await appsForChat(wanted.apps, chat);
  const chosen: ChosenForChat = {
    ...(wanted.instructions ? { instructions: wanted.instructions } : {}),
    ...(apps.length > 0 ? { apps } : {}),
    ...(startAt && agent?.nodes.some(node => node.id === startAt) ? { startAt, ...(alone ? { alone } : {}) } : {}),
  };
  const follows = followsAgent || (isSame && followsSavedAgent(chat));
  if (!agent || (saved && follows && !chosen.instructions && !chosen.apps && !chosen.alone)) return { flowId: id, chosen: orNone(chosen) };
  return {
    flowId: id,
    flowSnapshot: withAdditions(agent, chosen, tools),
    chosen: orNone({ ...chosen, ...(saved ? { newest: chat.isTry || followsAgent ? 'always' as const : true as const } : {}) }),
  };
}

/** It works with the apps on its own page, so none are kept here. */
async function withMemory(chat: Chat, wanted: ChatSetup): Promise<SetupFields> {
  const { id } = wanted.answerer;
  const slot = BehaviorSlotKeySchema.safeParse(wanted.options?.startAt ?? MAIN_ROLE);
  if (!slot.success) throw new ChatSetupError('Unknown ability of this agent.', 400);
  const fields = {
    personaTargetId: id,
    personaBehaviorSlotKey: slot.data,
    chosen: wanted.instructions ? { instructions: wanted.instructions } : undefined,
  };
  if (memoryAgentOf(chat) === id) return { ...fields, flowId: chat.flowId, flowSnapshot: chat.flowSnapshot };
  if (await getPersonaDeletionTombstone(id)) throw memoryAgentIsDeleted();
  const persona = await getPersona(id);
  if (!persona) throw new ChatSetupError(`The agent with memory "${wanted.answerer.name || id}" is gone.`, 404, 'answerer_missing');
  // Its dispatcher puts the agent it works with in place when it takes the next message.
  return { ...fields, flowId: '' };
}

const withNobody = ({ instructions, apps }: ChatSetup): SetupFields => ({
  flowId: '',
  chosen: orNone({ ...(instructions ? { instructions } : {}), ...(apps.length > 0 ? { apps } : {}) }),
});

/** What a chat has to keep so that `wanted` answers next. Throws when somebody or something wanted is not there. */
export async function prepareSetup(
  conversationId: string,
  chat: Chat,
  wanted: ChatSetup,
  options: PrepareOptions = {},
): Promise<SetupFields> {
  const { answerer, level } = wanted;
  if (answerer.kind === 'meeting') throw new ChatSetupError('Begin a new chat to let several talk with each other.', 400, 'chat-has-one');
  const fields = !answerer.id ? withNobody(wanted)
    : answerer.kind === 'memory' ? await withMemory(chat, wanted)
    : answerer.kind === 'agent' ? await withAgent(chat, wanted, options)
      : await withAi(conversationId, chat, await setupOfChat(conversationId, chat), wanted);
  return { ...fields, ...savedLevel(level, fields) };
}

/** The newest version of the chat's agent with what this chat gives it on top. `undefined` when the agent is gone. */
export async function newestCopy(chat: Chat): Promise<Flow | undefined> {
  const wholeAgent = await flowService.getFlow(chat.flowId);
  const saved = wholeAgent && partToTry(wholeAgent, chat.chosen);
  if (!saved) return undefined;
  if (chat.flowSnapshot && agentVersionOf(withoutAdditions(chat.flowSnapshot, chat.chosen)) === agentVersionOf(saved)) return chat.flowSnapshot;
  return withAdditions(saved, chat.chosen ?? {}, (await appsForChat(chat.chosen?.apps ?? [], chat)).tools);
}

export async function refreshChosenAppTools(chat: Chat): Promise<Flow | undefined> {
  const chosenApps = chat.chosen?.apps;
  if (!chat.flowSnapshot || !chosenApps?.some((app) => !app.tools)) return undefined;
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) return undefined;
  const discoveryName = configs.find((config) => !config.disabled && config.transport === 'stdio'
    && shippedDescriptorForConfig(config)?.packageId === '@mario.andreschak/mcp-flujo')?.name;
  const freshTools = new Map<string, string[]>();
  await Promise.all(chosenApps.filter((app) => !app.tools).map(async ({ server }) => {
    const resolved = appCalled(configs, server)?.name ?? server;
    const config = configs.find((item) => item.name === resolved && !item.disabled);
    if (!config || (await mcpService.getServerStatus(resolved)).away) return;
    const listed = await mcpService.listServerTools(resolved);
    if (!listed.error) freshTools.set(resolved, listed.tools.map(({ name }) => name));
  }));
  if (freshTools.size === 0) return undefined;
  if (isQuickChatFlowId(chat.flowId)) {
    let changed = false;
    const nodes = chat.flowSnapshot.nodes.map((node) => {
      const bound = node.data.properties?.boundServer;
      const live = typeof bound === 'string' ? freshTools.get(bound) : undefined;
      if (!live) return node;
      const enabledTools = bound === discoveryName
        ? [...new Set([...live, ...QUICK_CHAT_DISCOVERY_TOOLS])]
        : live;
      if (isDeepStrictEqual(node.data.properties?.enabledTools, enabledTools)) return node;
      changed = true;
      return { ...node, data: { ...node.data, properties: { ...node.data.properties, enabledTools } } };
    });
    return changed ? { ...chat.flowSnapshot, nodes } : undefined;
  }
  const base = withoutAdditions(chat.flowSnapshot, chat.chosen);
  const currentTools: Record<string, string[] | undefined> = Object.fromEntries(
    appsOfAgent(chat.flowSnapshot).map(({ server, tools }) => [server, tools]),
  );
  for (const { server, tools } of chosenApps) {
    const resolved = appCalled(configs, server)?.name ?? server;
    currentTools[resolved] = tools ?? freshTools.get(resolved) ?? currentTools[resolved];
  }
  const rebuilt = withAdditions(base, {
    ...chat.chosen,
    apps: chosenApps.map((app) => ({ ...app, server: appCalled(configs, app.server)?.name ?? app.server })),
  }, currentTools);
  return agentVersionOf(rebuilt) !== agentVersionOf(chat.flowSnapshot) ? rebuilt : undefined;
}
