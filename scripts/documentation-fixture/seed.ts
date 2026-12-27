import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { loadServerConfigs, replaceServerConfigs } from '@/backend/services/mcp/config';
import { getSchedulerService } from '@/backend/services/scheduler';
import { appendStatisticsEvent, createStatisticsEvent } from '@/backend/services/statistics';
import { openCollectionIndexes } from '@/utils/storage/collectionIndex';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { ChatSeeder } from '../lots-of-data/chats';
import { Dice, atMoment, takeOverClockAndIds } from '../lots-of-data/repeatable';
import { SIZES } from '../lots-of-data/sizes';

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

export async function seed(request: DocumentationRequest, log: (line: string) => void) {
  if (!process.env.FLUJO_DATA_DIR) throw new Error('FLUJO_DATA_DIR names no folder to fill.');
  takeOverClockAndIds();
  const today = Date.parse(`${request.today}T00:00:00Z`);

  return atMoment(today, new Dice(request.seed, 'documentation'), async () => {
    const model: Model = {
      id: 'documentation-model',
      name: 'stand-in-fast',
      displayName: 'Writing AI',
      ApiKey: 'stand-in',
      provider: 'openai',
      adapter: 'openai',
      baseUrl: `${request.standIns}/v1`,
      contextWindow: 200_000,
      supportsTools: true,
      favorite: true,
    };
    mustWork('Writing AI', await modelService.addModel(model));
    log('AI model: Writing AI');

    const existing = await loadServerConfigs();
    if (!Array.isArray(existing)) throw new Error(`Connected apps: ${existing.error}`);
    const app: MCPServerConfig = {
      name: 'microsoft-learn',
      givenName: 'Microsoft Learn',
      transport: 'streamable',
      serverUrl: `${request.standIns}/apps/microsoft-learn`,
      disabled: false,
      rootPath: '',
      env: {},
      _buildCommand: '',
      _installCommand: '',
      source: { type: 'remote' as const },
      favorite: true,
    };
    mustWork('Microsoft Learn', await replaceServerConfigs(new Map([
      ...existing.map(config => [config.name, config] as const),
      [app.name, app],
    ])));
    log('App: Microsoft Learn');

    const name = 'Website helper';
    const compiled = compileFlowSpec({
      name,
      nodes: [
        { key: 'start', type: 'start' },
        {
          key: 'research',
          type: 'process',
          label: 'Research the guide',
          prompt: 'Read the public guide and prepare a short checklist with source links.',
          model: model.id,
          servers: [{ name: app.name }],
        },
        { key: 'finish', type: 'finish' },
      ],
      edges: [
        { from: 'start', to: 'research' },
        { from: 'research', to: 'finish' },
      ],
    }, { models: [model], servers: [{ name: app.name }], flows: [] });
    if (!compiled.flow) throw new Error(`Website helper: ${JSON.stringify(compiled.issues)}`);
    const agent = Object.assign(compiled.flow, {
      name,
      description: 'Reads a public guide and turns it into a checked launch list.',
      favorite: true,
    });
    mustWork(name, await flowService.saveFlow(agent));
    log('Agent: Website helper');

    const scheduler = getSchedulerService();
    await scheduler.setPaused(true);
    const made = await scheduler.create({
      name: 'Monday website check',
      enabled: false,
      flowId: agent.id,
      prompt: 'Check the launch guide and note anything that changed.',
      trigger: { type: 'schedule', cron: '0 9 * * 1' },
      saveConversations: true,
    });
    if (!made.execution) throw new Error(`Monday website check: ${made.error}`);
    log('Automation: Monday website check');

    const chat = new ChatSeeder({
      size: SIZES.little,
      seed: request.seed,
      today,
      agents: [agent],
      projects: [],
      automations: [made.execution],
    });
    const finishedChat = await chat.chat(
      'finishedChat',
      'Website launch checklist',
      today - 30 * 60_000,
      2,
      state => ({
        messages: state.messages.map((message, index) => ({
          ...message,
          role: index === 0 ? 'user' : 'assistant',
          content: index === 0
            ? 'Prepare a short launch checklist for our website.'
            : 'Done. I prepared a five-step launch checklist and checked every source link.',
        })),
      }),
    );
    log('Chat: Website launch checklist');

    const timestamp = new Date(today - 30 * 60_000).toISOString();
    const usage = { inputTokens: 1_240, outputTokens: 186, cachedInputTokens: 320 };
    for (const event of [
      { type: 'run.started' as const, runId: 'documentation-run', source: 'chat' as const, flow: { id: agent.id, name }, timestamp },
      {
        type: 'model.attempt' as const,
        runId: 'documentation-run',
        model: { id: model.id, name: model.displayName },
        provider: { id: 'openai' },
        attempt: 1,
        outcome: 'completed' as const,
        durationMs: 2_400,
        usage,
        timestamp,
      },
      {
        type: 'run.finished' as const,
        runId: 'documentation-run',
        source: 'chat' as const,
        flow: { id: agent.id, name },
        outcome: 'completed' as const,
        durationMs: 2_800,
        usage,
        timestamp,
      },
    ]) {
      await appendStatisticsEvent(createStatisticsEvent(event));
    }
    await openCollectionIndexes().then(saveIndexesNow);

    return {
      chats: { finishedChat },
      words: { first: 'Prepare a short launch checklist for our website.', once: 'five-step' },
      working: [],
    };
  });
}
