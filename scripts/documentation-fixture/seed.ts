import type { SharedState } from '@/backend/execution/flow/types';
import { createPersonaFromRole, createPublicRole, saveMemoryItems } from '@/backend/services/enduringAgents';
import { flowService } from '@/backend/services/flow';
import { loadServerConfigs, replaceServerConfigs } from '@/backend/services/mcp/config';
import { modelService } from '@/backend/services/model';
import { getSchedulerService } from '@/backend/services/scheduler';
import { appendRunRecord } from '@/backend/services/scheduler/runHistory';
import { appendStatisticsEvent, createStatisticsEvent } from '@/backend/services/statistics';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { openCollectionIndexes } from '@/utils/storage/collectionIndex';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { getCurrentWorkspace } from '@/utils/workspace';
import { ChatSeeder, waitsForAnswerTo } from '../lots-of-data/chats';
import { saveFinishedWork } from '../lots-of-data/finishedWork';
import { Dice, atMoment, idFrom, takeOverClockAndIds } from '../lots-of-data/repeatable';
import { SIZES } from '../lots-of-data/sizes';
import { AGENTS, AIS, AUTOMATIONS, CHATS, LEARN, PLANNER, type Line } from './cafe';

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

async function seedAis(standIns: string): Promise<Model[]> {
  const models = AIS.map((ai): Model => ({
    ...ai, ApiKey: 'stand-in', provider: 'openai', adapter: 'openai', baseUrl: `${standIns}/v1`, contextWindow: 200_000, supportsTools: true,
  }));
  for (const model of models) mustWork(`AI model "${model.displayName}"`, await modelService.addModel(model));
  return models;
}

async function seedLearnApp(standIns: string): Promise<string[]> {
  const existing = await loadServerConfigs();
  if (!Array.isArray(existing)) throw new Error(`Connected apps: ${existing.error}`);
  const app: MCPServerConfig = {
    name: LEARN, givenName: 'Microsoft Learn', transport: 'streamable', serverUrl: `${standIns}/apps/${LEARN}`, disabled: false, rootPath: '', env: {},
    _buildCommand: '', _installCommand: '', source: { type: 'remote' }, favorite: true,
  };
  const all = new Map([...existing, app].map(config => [config.name, config]));
  mustWork('Connected apps', await replaceServerConfigs(all));
  return [...all.keys()];
}

async function seedAgents(models: Model[], apps: string[]): Promise<Map<string, Flow>> {
  const agents = new Map<string, Flow>();
  for (const { id, name, description, favorite, ...spec } of AGENTS) {
    const { flow, issues } = compileFlowSpec({ name, ...spec }, { models, servers: apps.map(app => ({ name: app })), flows: [] });
    if (!flow) throw new Error(`Agent "${name}": ${JSON.stringify(issues)}`);
    const agent = Object.assign(flow, { id, name, description, favorite });
    mustWork(`Agent "${name}"`, await flowService.saveFlow(agent));
    agents.set(id, agent);
  }
  return agents;
}

async function seedPlanner(today: number): Promise<void> {
  const { id, name, prompt, notes, works } = PLANNER;
  const role = await createPublicRole({ name, prompt });
  await createPersonaFromRole({ id, name, roleVersionId: role.currentVersionId });
  await saveMemoryItems(id, notes.map(({ text, isSure }, index) => {
    const createdAt = today - (notes.length - index) * DAY;
    return {
      schemaVersion: 1, id: `note-${index + 1}`, personaId: id, status: isSure ? 'active' : 'candidate', kind: 'semantic', scope: 'persona',
      trust: isSure ? 'explicit_user' : 'model_inference', content: text, confidence: 0.9, importance: 0.8, sourceRefs: [{ kind: 'conversation', id: 'planning' }],
      createdAt, updatedAt: createdAt,
    };
  }));
  await saveFinishedWork(getCurrentWorkspace(), id, works.map(({ asked, answer, hoursAgo }) => ({ asked, answer, at: today - hoursAgo * HOUR, isTask: true })));
}

async function seedAutomations(today: number): Promise<void> {
  const scheduler = getSchedulerService();
  await scheduler.setPaused(true);
  for (const { name, agent, prompt, trigger, runs, hoursBetween } of AUTOMATIONS) {
    const { execution, error } = await scheduler.create({ name, enabled: true, flowId: agent, prompt, trigger, saveConversations: true });
    if (!execution) throw new Error(`Automation "${name}": ${error}`);
    for (const [index, outputText] of [...runs.entries()].reverse()) {
      const firedAt = today - 2 * HOUR - index * hoursBetween * HOUR;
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
      const calls = used.map(({ app, tool, with: given, got }) => ({ id: `call_${idFrom(dice).replaceAll('-', '')}`, app, tool, given, got }));
      messages.push({
        id: idFrom(dice), timestamp: timestamp - 9_000, role: 'assistant', content: null, processNodeId,
        tool_calls: calls.map(({ id, app, tool, given }) => ({ id, type: 'function', function: { name: `${app}__${tool}`, arguments: JSON.stringify(given) } })),
        mcpToolCalls: Object.fromEntries(calls.map(({ id, app, tool }) => [id, { serverName: app, toolName: tool }])),
      });
      for (const { id, got } of calls) messages.push({ id: idFrom(dice), timestamp: timestamp - 6_000, role: 'tool', tool_call_id: id, content: got, processNodeId });
    }
    messages.push(from === 'person'
      ? { id: idFrom(dice), timestamp, role: 'user', content: text }
      : { id: idFrom(dice), timestamp, role: 'assistant', content: text, processNodeId });
  });
  return messages;
}

async function seedChats(request: DocumentationRequest, today: number, agents: Map<string, Flow>): Promise<Record<string, string>> {
  const chats: Record<string, string> = {};
  for (const { key, title, agent, hoursAgo, lines, asks } of CHATS) {
    const seeder = new ChatSeeder({ size: SIZES.little, seed: request.seed, today, agents: [agents.get(agent)!], projects: [], automations: [] });
    chats[key] = await seeder.chat(key, title, today - hoursAgo * HOUR, lines.length, (state, dice): Partial<SharedState> => {
      const messages = messagesOf(lines, state.updatedAt, dice, state.currentNodeId);
      return asks ? waitsForAnswerTo(() => asks)({ ...state, messages }, dice) : { messages };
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

  const models = await step('AI models', () => seedAis(request.standIns));
  const apps = await step('Connected apps', () => seedLearnApp(request.standIns));
  const agents = await step('Agents', () => seedAgents(models, apps));
  await step('An agent with memory', () => seedPlanner(today));
  await step('Automations', () => seedAutomations(today));
  const chats = await step('Chats', () => seedChats(request, today, agents));
  await step('Usage', () => seedUsage(request, today, models, [...agents.values()]));
  await step('Automations go on', () => getSchedulerService().setPaused(false));
  await step('The small lists of what is saved', () => openCollectionIndexes().then(saveIndexesNow));

  return { chats, words: { first: CHATS[0].lines[0].text, once: 'five-step' }, working: [] };
}
