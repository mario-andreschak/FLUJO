const completionMock = jest.fn();
const gatherContextMock = jest.fn();
const suggestToolsMock = jest.fn();
const suggestAgentsMock = jest.fn();
const loadFlowsMock = jest.fn();

jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: jest.fn().mockResolvedValue({
      id: 'model-1',
      name: 'Generator',
      adapter: 'openai',
      ApiKey: 'encrypted',
      maxTokens: 4096,
    }),
    resolveAndDecryptApiKey: jest.fn().mockResolvedValue('secret'),
  },
}));
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: (...args: unknown[]) => completionMock(...args) }),
}));
jest.mock('@/backend/services/flow/generationContext', () => ({
  gatherGenerationContext: (...args: unknown[]) => gatherContextMock(...args),
}));
jest.mock('@/backend/services/flow/assistedAuthoring', () => ({
  suggestToolsForFlowStep: (...args: unknown[]) => suggestToolsMock(...args),
  suggestAgentsForFlowStep: (...args: unknown[]) => suggestAgentsMock(...args),
}));
jest.mock('@/backend/services/flow', () => ({
  flowService: { loadFlows: (...args: unknown[]) => loadFlowsMock(...args) },
}));
jest.mock('@/backend/services/mcp/registryInstall', () => ({
  searchRegistry: jest.fn().mockResolvedValue([]),
  installRegistryServer: jest.fn().mockResolvedValue({ installed: false }),
}));
jest.mock('@/backend/services/mcp/autoInstall', () => ({
  loadAutoInstallSettings: jest.fn().mockResolvedValue({}),
  appendInstallAudit: jest.fn().mockResolvedValue(undefined),
}));

import { generateFlowVisually } from '@/backend/services/flow/visualGeneration';
import { modelService } from '@/backend/services/model';
import { STEP_KINDS, type StepKind } from '@/shared/types/flow/stepKinds';
import type { VisualGenerationEvent } from '@/shared/types/flow/visualGeneration';

const toolReply = (name: string, args: Record<string, unknown>, id: string) => ({
  completion: {
    choices: [{
      message: {
        content: null,
        tool_calls: [{
          id,
          type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        }],
      },
    }],
  },
});

beforeEach(() => {
  jest.clearAllMocks();
  loadFlowsMock.mockResolvedValue([]);
  gatherContextMock.mockResolvedValue({
    blocks: {
      models: [{ id: 'model-1', name: 'Generator' }],
      servers: [{
        name: 'files',
        connected: true,
        tools: [{ name: 'write_file', description: 'Write a file' }],
      }],
      flows: [],
    },
    compile: {
      models: [{ id: 'model-1', name: 'Generator' }],
      servers: [{ name: 'files' }],
      serverTools: { files: ['write_file'] },
      flows: [],
    },
    validatorServers: [{ name: 'files', status: 'connected' }],
    catalog: 'AVAILABLE MODELS\n- model-1\nAVAILABLE MCP SERVERS\n- files/write_file',
  });
  suggestToolsMock.mockResolvedValue({
    nodeId: 'preview-step',
    suggestions: [{ server: 'files', tool: 'write_file', reason: 'exports the answer' }],
    proposedPrompt: 'Write the finished answer with ${tool:files__write_file}.',
  });
  suggestAgentsMock.mockResolvedValue({ nodeId: 'preview-step', suggestions: [] });

  let controllerTurn = 0;
  let agentId = '';
  completionMock.mockImplementation(async (input: {
    messages: Array<{ role: string; content?: string }>;
  }) => {
    controllerTurn += 1;
    if (controllerTurn === 1) {
      return toolReply('create_agent', {
        name: 'Writing helper',
        goal: 'Create and save a polished answer',
      }, 'call-create');
    }
    if (controllerTurn === 2) {
      const created = JSON.parse(String(input.messages.at(-1)?.content));
      agentId = created.agentId;
      return toolReply('add_step', {
        agentId,
        stepId: 'write_answer',
        label: 'Write answer',
        task: 'Write the finished answer.',
      }, 'call-step');
    }
    if (controllerTurn === 3) {
      return toolReply('decide_suggestions', {
        agentId,
        stepId: 'write_answer',
        toolDecisions: [{
          server: 'files',
          tool: 'write_file',
          decision: 'accepted',
          reason: 'The requested output must be written to a file.',
        }],
        agentDecisions: [],
      }, 'call-decide');
    }
    if (controllerTurn === 4) {
      return toolReply('finish_agent', { agentId }, 'call-finish-agent');
    }
    return toolReply('finish_session', {}, 'call-finish-session');
  });
});

describe('visual flow generation controller', () => {
  it('denies an owner-bound model before starting a session or provider request', async () => {
    jest.mocked(modelService.getModel).mockResolvedValueOnce({
      id: 'model-1', name: 'bound', ApiKey: '', ownerCredentialBinding: null,
    } as unknown as Awaited<ReturnType<typeof modelService.getModel>>);
    const events: VisualGenerationEvent[] = [];

    await expect(generateFlowVisually({
      description: 'Create a writer', modelId: 'model-1', maxDepth: 4,
    }, (event) => events.push(event), new AbortController().signal))
      .rejects.toThrow(/authorized model-step transport/i);
    expect(events).toEqual([]);
    expect(completionMock).not.toHaveBeenCalled();
  });
  it('streams real guided mutations, suggestion decisions, and a compiled unsaved result', async () => {
    const events: VisualGenerationEvent[] = [];
    await generateFlowVisually({
      description: 'Write my answer to a file',
      modelId: 'model-1',
      maxDepth: 8,
      allowInstall: false,
    }, (event) => events.push(event), new AbortController().signal);

    expect(events[0]).toEqual(expect.objectContaining({ type: 'session-started', maxDepth: 8 }));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'agent-created' }),
      expect.objectContaining({ type: 'step-added' }),
      expect.objectContaining({ type: 'flow-preview' }),
      expect.objectContaining({ type: 'suggestions' }),
      expect.objectContaining({
        type: 'suggestion-decision',
        decision: expect.objectContaining({
          kind: 'tool',
          decision: 'accepted',
          label: 'files / write_file',
        }),
      }),
    ]));
    const complete = events.find((event) => event.type === 'complete');
    expect(complete).toBeDefined();
    if (!complete || complete.type !== 'complete') return;
    expect(complete.result.flows).toHaveLength(1);
    expect(complete.result.validation.errorCount).toBe(0);
    expect(complete.result.flow.nodes.some((node) => node.type === 'mcp')).toBe(true);
    const previews = events.filter((event) => event.type === 'flow-preview');
    expect(previews.length).toBeGreaterThanOrEqual(2);
    expect(previews.some((event) => event.type === 'flow-preview'
      && event.flow.nodes.some((node) => node.type === 'mcp'))).toBe(true);
    expect(complete.result.flow.nodes.find((node) => node.type === 'process')?.data.properties)
      .toEqual(expect.objectContaining({ inputMode: 'full-history', outputMode: 'latest-message' }));
    expect(loadFlowsMock).not.toHaveBeenCalledWith(expect.objectContaining({ save: true }));

    const firstInput = completionMock.mock.calls[0][0];
    expect(firstInput.temperature).toBe(0);
    expect(firstInput.messages[0].content).toContain('at most 8 nested helper level(s)');
  });

  type Tools = Record<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>;
  /** What an AI that uses the tools like this builds. */
  const builtWith = async (use: (tools: Tools) => Promise<unknown>) => {
    completionMock.mockReset().mockImplementation(async ({ localToolExecutors }: { localToolExecutors: Tools }) => {
      await use(localToolExecutors);
      await localToolExecutors.finish_session({});
      return { completion: { choices: [{ message: { content: 'Done.' } }] } };
    });
    const events: VisualGenerationEvent[] = [];
    await generateFlowVisually({ description: 'What Marc wants', modelId: 'model-1', maxDepth: 1 }, (event) => events.push(event), new AbortController().signal);
    const complete = events.find((event) => event.type === 'complete');
    if (complete?.type !== 'complete') throw new Error('No agent was handed over.');
    return complete.result;
  };

  it('builds a question to the person, a second AI, a way back after a no and a start every morning', async () => {
    const context = await gatherContextMock();
    gatherContextMock.mockResolvedValue({
      ...context,
      compile: { ...context.compile, models: [...context.compile.models, { id: 'model-2', name: 'Checker' }] },
    });
    suggestToolsMock.mockResolvedValue({ nodeId: 'preview-step', suggestions: [], proposedPrompt: '' });
    let wrongAi: Record<string, unknown> = {};
    const { flow, start, leftToDo, validation } = await builtWith(async tools => {
      const { agentId } = await tools.create_agent({ name: 'Refunds', goal: 'Answer refunds every morning' });
      const addAi = async (step: Record<string, unknown>) => {
        const answer = await tools.add_step({ agentId, kind: 'process', ...step });
        await tools.decide_suggestions({ agentId, stepId: step.stepId, toolDecisions: [], agentDecisions: [] });
        return answer;
      };
      await addAi({ stepId: 'draft', label: 'Draft', task: 'Write an answer.' });
      wrongAi = await addAi({ stepId: 'check', label: 'Check', task: 'Check the refund.', settings: { model: 'No such AI' } });
      await tools.update_step({ agentId, stepId: 'check', settings: { model: 'model-2' } });
      await tools.add_step({ agentId, stepId: 'ask', kind: 'human', label: 'Ask me', task: 'May this answer go out?' });
      await addAi({ stepId: 'send', label: 'Send', task: 'Send the answer.' });
      await tools.set_routes({ agentId, routes: [
        { from: 'draft', to: 'check' }, { from: 'check', to: 'ask' }, { from: 'ask', to: 'send' }, { from: 'ask', to: 'draft', humanOutcome: 'rejected' },
      ] });
      expect(await tools.set_start({ type: 'schedule', cron: 'every morning', message: 'Look at the refunds.' })).toMatchObject({ ok: false });
      await tools.set_start({ type: 'schedule', cron: '0 8 * * *', message: 'Look at the refunds.' });
      await tools.leave_to_person({ text: 'Gmail is not connected yet.', place: 'apps' });
    });

    expect(wrongAi.problems).toEqual([expect.stringContaining('No such AI')]);
    expect(validation.issues.filter(({ severity }) => severity === 'error')).toEqual([]);
    const step = (name: string) => flow.nodes.find(node => node.data.label === name)!;
    expect(step('Ask me').data).toMatchObject({ type: 'human', properties: { mode: 'approval', prompt: 'May this answer go out?' } });
    expect([step('Draft'), step('Check')].map(({ data }) => data.properties!.boundModel)).toEqual(['model-1', 'model-2']);
    const waysOfAsk = flow.edges.filter(({ source }) => source === step('Ask me').id);
    expect(waysOfAsk.map(({ target, data }) => [target, (data as { humanOutcome?: string }).humanOutcome])).toEqual([[step('Send').id, undefined], [step('Draft').id, 'rejected']]);
    expect(start).toEqual({ type: 'schedule', cron: '0 8 * * *', message: 'Look at the refunds.' });
    expect(leftToDo).toEqual([{ text: 'Gmail is not connected yet.', place: 'apps' }]);
    expect(flow.nodes.find(({ data }) => data.type === 'start')!.data.properties?.promptTemplate ?? '').toBe('');
  });

  it('can make every kind of step the editor offers', async () => {
    const settings: Record<StepKind, object> = {
      process: {}, human: {}, subflow: { flow: 'Mailer' }, signal: { topic: 'refund' },
      static: { entries: [{ kind: 'message', role: 'user', content: 'Always the same.' }] },
    };
    const context = await gatherContextMock();
    gatherContextMock.mockResolvedValue({ ...context, compile: { ...context.compile, flows: [{ id: 'mailer', name: 'Mailer' }] } });
    const { flow, validation } = await builtWith(async tools => {
      const { agentId } = await tools.create_agent({ name: 'All', goal: 'Everything' });
      for (const kind of STEP_KINDS) {
        const answer = await tools.add_step({ agentId, stepId: kind, kind, label: kind, task: 'Do it.', settings: settings[kind] });
        expect(answer).toMatchObject({ ok: true });
        expect(answer.problems).toBeUndefined();
        if (kind === 'process') await tools.decide_suggestions({ agentId, stepId: kind, toolDecisions: [], agentDecisions: [] });
      }
    });
    expect(validation.issues).toEqual([]);
    expect(flow.nodes.map(({ data }) => data.type)).toEqual(['start', ...STEP_KINDS, 'finish']);
  });

  it('builds an agent of any size and keeps every step', async () => {
    let turn = 0;
    let agentId = '';
    const task = 'Work on this part carefully. '.repeat(1_500);
    completionMock.mockReset().mockImplementation(async (input: { messages: Array<{ content?: string }> }) => {
      turn += 1;
      if (turn === 1) return toolReply('create_agent', { name: 'Long work', goal: 'Do many things' }, 'create');
      if (turn === 2) agentId = JSON.parse(String(input.messages.at(-1)?.content)).agentId;
      const step = Math.floor(turn / 2);
      if (step > 200) return turn % 2 === 0 ? toolReply('finish_agent', { agentId }, 'agent') : toolReply('finish_session', {}, 'session');
      return turn % 2 === 0
        ? toolReply('add_step', { agentId, stepId: `step_${step}`, label: `Step ${step}`, task }, `step-${step}`)
        : toolReply('decide_suggestions', { agentId, stepId: `step_${step}`, toolDecisions: [{ server: 'files', tool: 'write_file', decision: 'rejected', reason: 'Not needed.' }], agentDecisions: [] }, `decide-${step}`);
    });
    const events: VisualGenerationEvent[] = [];
    await generateFlowVisually({ description: 'Do many things', modelId: 'model-1', maxDepth: 1, allowInstall: false },
      (event) => events.push(event), new AbortController().signal);

    const complete = events.find((event) => event.type === 'complete');
    if (complete?.type !== 'complete') throw new Error('No agent was handed over.');
    const steps = complete.result.flow.nodes.filter((node) => node.type === 'process');
    expect(steps).toHaveLength(200);
    expect(steps.every((node) => String(node.data.properties?.promptTemplate).includes(task.trim()))).toBe(true);
  });

  it('hands the draft over when the AI only looks around and builds nothing more', async () => {
    let turn = 0;
    completionMock.mockReset().mockImplementation(async () => {
      turn += 1;
      if (turn > 500) throw new Error('It never ended.');
      if (turn === 1) return toolReply('create_agent', { name: 'Stuck', goal: 'Something' }, 'create');
      return toolReply('no_such_action', {}, `look-${turn}`);
    });
    const events: VisualGenerationEvent[] = [];
    await generateFlowVisually({ description: 'Something', modelId: 'model-1', maxDepth: 1, allowInstall: false },
      (event) => events.push(event), new AbortController().signal);
    expect(events.some((event) => event.type === 'complete')).toBe(true);
  });

  const inCircles: Array<[string, (turn: number, agentId: string) => [string, Record<string, unknown>]]> = [
    ['sets the same routes', (_turn, agentId) => ['set_routes', { agentId, routes: [] }]],
    ['finishes the same agent', (_turn, agentId) => ['finish_agent', { agentId }]],
    ['changes a step back and forth', (turn, agentId) => ['update_step', { agentId, stepId: 'one', task: turn % 2 ? 'Do this.' : 'Do that.' }]],
    ['tries an app that cannot be installed', () => ['install_mcp_server', { name: 'no-such-app' }]],
  ];
  const building = { description: 'Something', modelId: 'model-1', maxDepth: 1, allowInstall: true };

  it.each(inCircles)('hands the draft over when the AI again and again %s', async (_what, action) => {
    let turn = 0;
    let agentId = '';
    completionMock.mockReset().mockImplementation(async (input: { messages: Array<{ content?: string }> }) => {
      turn += 1;
      if (turn > 500) throw new Error('It never ended.');
      if (turn === 1) return toolReply('create_agent', { name: 'Stuck', goal: 'Something' }, 'create');
      if (turn === 2) {
        agentId = JSON.parse(String(input.messages.at(-1)?.content)).agentId;
        return toolReply('add_step', { agentId, stepId: 'one', label: 'One', task: 'Do it.' }, 'add');
      }
      if (turn === 3) return toolReply('decide_suggestions', { agentId, stepId: 'one', toolDecisions: [], agentDecisions: [] }, 'decide');
      return toolReply(...action(turn, agentId), `again-${turn}`);
    });
    const events: VisualGenerationEvent[] = [];
    await generateFlowVisually(building, (event) => events.push(event), new AbortController().signal);
    expect(events.some((event) => event.type === 'complete')).toBe(true);
    expect(turn).toBeLessThan(40);
  });

  it.each(inCircles)('ends an AI that runs its own tool loop when it again and again %s', async (_what, action) => {
    completionMock.mockReset().mockImplementation(async ({ localToolExecutors: tools, signal }: {
      localToolExecutors: Record<string, (args: Record<string, unknown>) => Promise<{ agentId: string }>>; signal: AbortSignal;
    }) => {
      const { agentId } = await tools.create_agent({ name: 'Stuck', goal: 'Something' });
      await tools.add_step({ agentId, stepId: 'one', label: 'One', task: 'Do it.' });
      await tools.decide_suggestions({ agentId, stepId: 'one', toolDecisions: [], agentDecisions: [] });
      for (let turn = 1; turn <= 500; turn += 1) {
        signal.throwIfAborted();
        const [name, args] = action(turn, agentId);
        await tools[name](args);
      }
      throw new Error('It never ended.');
    });
    const events: VisualGenerationEvent[] = [];
    await generateFlowVisually(building, (event) => events.push(event), new AbortController().signal);
    expect(events.some((event) => event.type === 'complete')).toBe(true);
  });

  it('tells what the AI answered when it does not build, without a key that stands in it', async () => {
    completionMock.mockReset().mockRejectedValue(Object.assign(new Error('No model "gpt-5.6-terra" for Bearer private-test-token'), { code: 'modelNotFound', status: 404 }));
    const events: VisualGenerationEvent[] = [];
    await generateFlowVisually(building, (event) => events.push(event), new AbortController().signal);
    expect(events.at(-1)).toMatchObject({
      type: 'error', error: 'No model "gpt-5.6-terra" for Bearer [REDACTED]', lastError: { code: 'modelNotFound', httpStatus: 404 },
    });
    expect(JSON.stringify(events)).not.toContain('private-test-token');
  });

  it('stops the request to the AI when the person closes the window', async () => {
    const closed = new AbortController();
    completionMock.mockReset().mockImplementation(async ({ signal }: { signal: AbortSignal }) => {
      closed.abort();
      signal.throwIfAborted();
    });
    await expect(generateFlowVisually(building, () => undefined, closed.signal)).rejects.toThrow('aborted');
  });
});
