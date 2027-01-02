import { savedLevel } from '@/backend/execution/flow/approvalSetting';
import type { SharedState } from '@/backend/execution/flow/types';
import { changeDashboard } from '@/backend/services/dashboard';
import { createPersonaFromRole, createPublicRole, readPersonaComposition, saveMemoryItems, updatePersonaSettings } from '@/backend/services/enduringAgents';
import { renameThisMachine } from '@/backend/services/fleet/identity';
import { flowService } from '@/backend/services/flow';
import { loadServerConfigs, replaceServerConfigs } from '@/backend/services/mcp/config';
import { modelService } from '@/backend/services/model';
import { getSchedulerService } from '@/backend/services/scheduler';
import { appendRunRecord } from '@/backend/services/scheduler/runHistory';
import { appendStatisticsEvent, createStatisticsEvent } from '@/backend/services/statistics';
import { createDefaultSettings } from '@/shared/config/defaultSettings';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { promptHandoffsForNode, readPrompt, writePrompt } from '@/utils/shared/handoffPrompt';
import { nextStarts } from '@/utils/shared/timetable';
import { saveItem } from '@/utils/storage/backend';
import { openCollectionIndexes } from '@/utils/storage/collectionIndex';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { getCurrentWorkspace } from '@/utils/workspace';
import { ChatSeeder, waitsForAnswerTo } from '../lots-of-data/chats';
import { saveFinishedWork } from '../lots-of-data/finishedWork';
import { Dice, atMoment, idFrom, takeOverClockAndIds } from '../lots-of-data/repeatable';
import { SIZES } from '../lots-of-data/sizes';
import { AGENTS, AIS, AUTOMATIONS, CHATS, COMPUTER, LEARN, TILES, WITH_MEMORY, type Automation, type Line } from './cafe';
import { BOARD, VIEWS } from './cafe-board.mjs';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

interface DocumentationRequest {
  fixture: 'documentation';
  seed: number;
  today: string;
  standIns: string;
}

const mustWork = <T extends { success?: boolean; error?: string }>(what: string, result: T): T => {
  if (result.success === false || result.error) throw new Error(`${what}: ${result.error ?? 'not saved'}`);
  return result;
};

/** What the café has settled long ago, so nothing asks for it on the pictures. */
async function seedSettings(): Promise<void> {
  await renameThisMachine(COMPUTER);
  await saveItem(StorageKey.SPEECH_SETTINGS, { ...createDefaultSettings(), noPasswordLine: 'gone', telemetry: { enabled: false } });
}

async function seedAis(standIns: string): Promise<Model[]> {
  const models = AIS.map((ai): Model => ({
    ApiKey: 'stand-in', provider: 'openai', adapter: 'openai', baseUrl: `${standIns}/v1`, contextWindow: 200_000, supportsTools: true, ...ai,
  }));
  for (const model of models) mustWork(`AI model "${model.displayName}"`, await modelService.addModel(model));
  return models;
}

async function seedApps(standIns: string): Promise<string[]> {
  const existing = await loadServerConfigs();
  if (!Array.isArray(existing)) throw new Error(`Connected apps: ${existing.error}`);
  const app = (name: string, givenName: string, more: Partial<MCPServerConfig>) => ({
    name, givenName, transport: 'streamable', serverUrl: `${standIns}/apps/${name}`, disabled: false, rootPath: '', env: {},
    _buildCommand: '', _installCommand: '', source: { type: 'remote' }, ...more,
  }) as MCPServerConfig;
  const news = [app(LEARN, 'Microsoft Learn', { favorite: true }), app(BOARD, 'Café board', { enableMcpApps: true })];
  const all = new Map([...existing, ...news].map(config => [config.name, config]));
  mustWork('Connected apps', await replaceServerConfigs(all));
  return [...all.keys()];
}

/** The agent once a person wrote when it goes from one step to another. */
function withWordsOfWay(agent: Flow, from: string, to: string, words: string): Flow {
  const ways = promptHandoffsForNode(agent, from);
  const { toolName } = ways.find(({ targetId }) => targetId === to)!;
  return {
    ...agent,
    nodes: agent.nodes.map(node => {
      if (node.id !== from) return node;
      const { text, conditions } = readPrompt(node.data.properties?.promptTemplate, ways);
      const promptTemplate = writePrompt({ text, conditions: new Map(conditions).set(toolName, words) });
      return { ...node, data: { ...node.data, properties: { ...node.data.properties, promptTemplate } } };
    }),
  };
}

async function seedAgents(models: Model[], apps: string[]): Promise<Map<string, Flow>> {
  const agents = new Map<string, Flow>();
  for (const { id, name, description, favorite, ways = [], ...spec } of AGENTS) {
    const { flow, issues } = compileFlowSpec({ name, ...spec }, { models, servers: apps.map(app => ({ name: app })), flows: [] });
    if (!flow) throw new Error(`Agent "${name}": ${JSON.stringify(issues)}`);
    const steps = flow.nodes.filter(({ type }) => type !== 'mcp');
    const idOf = (key: string) => steps[spec.nodes.findIndex(node => node.key === key)].id;
    const said = ways.reduce((agent, { from, to, when }) => withWordsOfWay(agent, idOf(from), idOf(to), when), flow);
    const agent = { ...said, id, name, description, favorite };
    mustWork(`Agent "${name}"`, await flowService.saveFlow(agent));
    agents.set(id, agent);
  }
  return agents;
}

async function seedAgentWithMemory({ id, name, prompt, notes, works, favorite, isPaused }: (typeof WITH_MEMORY)[number], today: number): Promise<void> {
  const role = await createPublicRole({ name, prompt });
  await createPersonaFromRole({ id, name, mission: prompt, roleVersionId: role.currentVersionId });
  await saveMemoryItems(id, notes.map(({ text, isSure }, index) => {
    const createdAt = today - (notes.length - index) * DAY;
    return {
      schemaVersion: 1, id: `note-${id}-${index + 1}`, personaId: id, status: isSure ? 'active' : 'candidate', kind: 'semantic', scope: 'persona',
      trust: isSure ? 'explicit_user' : 'model_inference', content: text, confidence: 0.9, importance: 0.8, sourceRefs: [{ kind: 'conversation', id: 'planning' }],
      createdAt, updatedAt: createdAt,
    };
  }));
  await saveFinishedWork(getCurrentWorkspace(), id, works.map(({ asked, answer, hoursAgo }) => ({ asked, answer, at: today - hoursAgo * HOUR, isTask: true })));
  if (favorite || isPaused) await updatePersonaSettings(id, { favorite, ...(isPaused ? { lifecycleState: 'sleeping' } : {}) });
}

async function seedStartsOf({ id, automation }: (typeof WITH_MEMORY)[number]): Promise<void> {
  if (!automation) return;
  const { behaviorCards: [{ effectiveFlowRef: flowId }] } = (await readPersonaComposition(id))!;
  const { error } = await getSchedulerService().create({
    name: automation.name, enabled: true, flowId, personaId: id, behaviorSlotKey: 'primary', prompt: automation.name, trigger: { type: 'schedule', cron: automation.cron },
  });
  if (error) throw new Error(`Automation "${automation.name}": ${error}`);
}

/** When it ran before today, the newest first. */
function ranAt({ trigger, runs, hoursBetween = 24 }: Automation, today: number): number[] {
  if (trigger.type !== 'schedule') return runs.map((_run, index) => today - 2 * HOUR - index * hoursBetween * HOUR);
  const starts = nextStarts(trigger, 100, new Date(today - 60 * DAY)).map(start => start.getTime()).filter(start => start < today);
  return starts.slice(-runs.length).reverse();
}

async function seedAutomations(today: number): Promise<void> {
  const scheduler = getSchedulerService();
  await scheduler.setPaused(true);
  for (const automation of AUTOMATIONS) {
    const { name, agent, prompt, trigger, runs } = automation;
    const starts = ranAt(automation, today);
    const { execution, error } = await scheduler.create({ name, enabled: true, flowId: agent, prompt, trigger, saveConversations: true });
    if (!execution) throw new Error(`Automation "${name}": ${error}`);
    for (const [index, outputText] of [...runs.entries()].reverse()) {
      const firedAt = starts[index];
      await appendRunRecord(execution.id, {
        runId: crypto.randomUUID(), executionGenerationId: execution.generationId, conversationId: crypto.randomUUID(), firedAt: new Date(firedAt).toISOString(),
        finishedAt: new Date(firedAt + 40_000).toISOString(), triggerSummary: trigger.type, cause: { kind: trigger.type === 'webhook' ? 'webhook' : 'schedule' },
        status: 'completed', outputText,
      });
    }
  }
}

function messagesOf(lines: Line[], endsAt: number, dice: Dice, processNodeId?: string): FlujoChatMessage[] {
  const messages: FlujoChatMessage[] = [];
  const startsAt = endsAt - lines.length * 60_000;
  lines.forEach(({ from, text, used = [] }, index) => {
    const timestamp = startsAt + (index + 1) * 60_000;
    if (used.length) {
      const calls = used.map(({ app, tool, with: given, got, view }) => ({ id: `call_${idFrom(dice).replaceAll('-', '')}`, app, tool, given, got, view }));
      messages.push({
        id: idFrom(dice), timestamp: timestamp - 9_000, role: 'assistant', content: null, processNodeId,
        tool_calls: calls.map(({ id, app, tool, given }) => ({ id, type: 'function', function: { name: `${app}__${tool}`, arguments: JSON.stringify(given) } })),
        mcpToolCalls: Object.fromEntries(calls.map(({ id, app, tool }) => [id, { serverName: app, toolName: tool }])),
      });
      for (const { id, app, tool, got, view } of calls) {
        messages.push({
          id: idFrom(dice), timestamp: timestamp - 6_000, role: 'tool', tool_call_id: id, content: got, processNodeId,
          ...(view ? { ui: { uri: view, serverName: app, toolName: tool } } : {}),
        });
      }
    }
    messages.push(from === 'person'
      ? { id: idFrom(dice), timestamp, role: 'user', content: text }
      : { id: idFrom(dice), timestamp, role: 'assistant', content: text, processNodeId });
  });
  return messages;
}

async function seedChats(request: DocumentationRequest, today: number, agents: Map<string, Flow>): Promise<Record<string, string>> {
  const chats: Record<string, string> = {};
  for (const { key, title, agent, hoursAgo, lines, asks, withMemory } of CHATS) {
    const seeder = new ChatSeeder({ size: SIZES.little, seed: request.seed, today, agents: [agents.get(agent)!], projects: [], automations: [] });
    chats[key] = await seeder.chat(key, title, today - hoursAgo * HOUR, lines.length, (state, dice): Partial<SharedState> => {
      const talk = {
        messages: messagesOf(lines, state.updatedAt, dice, state.currentNodeId), ...savedLevel('matters', state),
        ...(withMemory ? { personaAttribution: { personaId: withMemory } } : {}),
      };
      return asks ? { ...talk, ...waitsForAnswerTo(() => asks)({ ...state, ...talk }, dice) } : talk;
    });
  }
  return chats;
}

async function seedUsage(request: DocumentationRequest, today: number, models: Model[], agents: Flow[]): Promise<void> {
  for (let back = 6; back >= 0; back -= 1) {
    const dice = new Dice(request.seed, 'usage', back);
    const midnight = today - (back + 1) * DAY;
    await atMoment(midnight, dice, async () => {
      for (let run = dice.between(5, 14); run > 0; run -= 1) {
        const runId = crypto.randomUUID();
        const [agent, model] = [dice.oneOf(agents), dice.oneOf(models)];
        const timestamp = new Date(midnight + dice.between(7 * 60, 19 * 60) * 60_000).toISOString();
        const usage = { inputTokens: dice.between(4_000, 60_000), outputTokens: dice.between(200, 3_000), cachedInputTokens: dice.below(3_000) };
        const about = { runId, flow: { id: agent.id, name: agent.name }, source: dice.oneOf(['chat', 'chat', 'schedule'] as const), timestamp };
        for (const event of [
          { type: 'run.started' as const, ...about },
          {
            type: 'model.attempt' as const, runId, model: { id: model.id, name: model.displayName }, provider: { id: 'openai' }, attempt: 1,
            outcome: 'completed' as const, durationMs: dice.between(1_500, 40_000), usage, timestamp,
          },
          { type: 'run.finished' as const, ...about, outcome: 'completed' as const, durationMs: dice.between(2_000, 60_000), usage },
        ]) await appendStatisticsEvent(createStatisticsEvent(event));
      }
    });
  }
}

const seedDashboard = () => changeDashboard({
  added: TILES.map(({ view, width, height }) => {
    const uri = `ui://${BOARD}/${view}` as keyof typeof VIEWS;
    return { id: view, serverName: BOARD, uri, name: VIEWS[uri].name, number: 1, width, height };
  }),
});

/** Fills one FLUJO with the café of cafe.ts, for the pictures of the guides and of the website. */
export async function seed(request: DocumentationRequest, log: (line: string) => void) {
  if (!process.env.FLUJO_DATA_DIR) throw new Error('FLUJO_DATA_DIR names no folder to fill.');
  takeOverClockAndIds();
  const today = Date.parse(`${request.today}T00:00:00Z`);
  const step = async <T>(what: string, make: () => Promise<T>): Promise<T> => {
    const made = await atMoment(today, new Dice(request.seed, what), make);
    log(what);
    return made;
  };

  await step('Settings', seedSettings);
  const models = await step('AI models', () => seedAis(request.standIns));
  const apps = await step('Connected apps', () => seedApps(request.standIns));
  const agents = await step('Agents', () => seedAgents(models, apps));
  for (const one of WITH_MEMORY) await step(one.name, () => seedAgentWithMemory(one, today));
  await step('Dashboard', seedDashboard);
  await step('Automations', () => seedAutomations(today));
  await step('What agents with memory do by themselves', async () => { for (const one of WITH_MEMORY) await seedStartsOf(one); });
  const chats = await step('Chats', () => seedChats(request, today, agents));
  await step('Usage', () => seedUsage(request, today, models, [...agents.values()]));
  await step('Automations go on', () => getSchedulerService().setPaused(false));
  await step('The small lists of what is saved', () => openCollectionIndexes().then(saveIndexesNow));

  return { chats, words: { first: CHATS[0].lines[0].text, once: 'five-step' }, working: [] };
}
