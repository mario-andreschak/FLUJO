/** What waits while one automation works alone, what does not, and what the person sees of it. Real routes, runs and files. */
import { CALL_HEADER } from '@/backend/services/model/ownRequests';
import type { ConversationListItem } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { PlannedExecution, PlannedExecutionStatus } from '@/shared/types/plannedExecution';
import type { StorageKey } from '@/shared/types/storage';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

const jim = chatWithJim();
const node = (id: string, type: string, properties: Record<string, unknown> = {}) =>
  ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const agentWith = (id: string, boundModel: string, app?: string) => ({
  id, name: id,
  nodes: [node('start', 'start'), node('work', 'process', { boundModel, promptTemplate: `You are ${id}.` }), ...app ? [node('app', 'mcp', { boundServer: app, enabledTools: ['Helper', 'helper'] })] : []],
  edges: [
    { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
    ...app ? [{ id: 'work-app', source: 'work', target: 'app', data: { edgeType: 'mcp' } }] : [],
  ],
}) as unknown as Flow;

const scheduler = () => jim.flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
const automation = async (name: string, more: Partial<PlannedExecution> = {}): Promise<PlannedExecution> => {
  const { execution, error } = await scheduler().create({
    name, enabled: true, flowId: 'agent', prompt: `work of ${name}`, trigger: { type: 'schedule', cron: '0 9 1 1 *' }, ...more,
  } as Parameters<ReturnType<typeof scheduler>['create']>[0]);
  if (!execution) throw new Error(error);
  return execution;
};
const alone = { startRestriction: 'exclusive', superExclusive: true } as const;
/** As the time makes it start. */
const start = (execution: PlannedExecution) => scheduler().fire(execution, { kind: 'schedule', summary: 'Its time' });
const statusOf = async ({ id }: PlannedExecution): Promise<PlannedExecutionStatus> => {
  const { executions } = await (await fetch('/api/planned-executions')).json() as { executions: Array<{ execution: PlannedExecution; status: PlannedExecutionStatus }> };
  return executions.find(({ execution }) => execution.id === id)!.status;
};
const isAskedAbout = (text: string) => jim.isThinkingAbout(text);
const rowOf = async (chat: string): Promise<ConversationListItem | undefined> => {
  const { groups: { needsYou, working, automations }, rows } = await jim.flujo.api().list({});
  return [...needsYou, ...working, ...automations, ...rows].find(({ id }) => id === chat);
};
const ask = (body: object, headers: Record<string, string> = {}) => fetch('/v1/chat/completions', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ model: 'flow-Helper', ...body }),
});

const { PORT } = process.env;
let address = '';
beforeAll(async () => {
  address = await fetch('/v1/models').then(({ url }) => new URL(url).origin);
  process.env.PORT = new URL(address).port;
  const { saveItem, loadItem } = jim.flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const { flowService } = jim.flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const { mcpService } = jim.flujo.part<typeof import('@/backend/services/mcp')>('backend/services/mcp');
  const models = await loadItem<object[]>('models' as StorageKey, []);
  await saveItem('models' as StorageKey, [...models, {
    id: 'own', name: 'flow-Helper', provider: 'openai', adapter: 'openai', ApiKey: 'none', baseUrl: `${address}/v1`,
  }]);
  await flowService.saveFlow(agentWith('Helper', 'played'));
  await flowService.saveFlow(agentWith('asks-by-app', 'played', 'own-flows'));
  await flowService.saveFlow(agentWith('asks-by-model', 'own'));
  await mcpService.updateServerConfig('own-flows', {
    name: 'own-flows', transport: 'streamable', serverUrl: `${address}/mcp-flows`, disabled: false, autoApprove: [], rootPath: '', env: {}, _buildCommand: '', _installCommand: '',
  } as never, { add: true });
});
beforeEach(() => { jim.flujo.ai.thinks = true; });
afterAll(() => { process.env.PORT = PORT; if (PORT === undefined) delete process.env.PORT; });

describe('work of the automation itself that comes back over the web address of FLUJO', () => {
  it('passes as a tool of /mcp-flows', async () => {
    const running = start(await automation('by-app', { ...alone, flowId: 'asks-by-app' }));
    await isAskedAbout('work of by-app');
    const { encodeToolName } = jim.flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
    await jim.flujo.ai.goOn('work of by-app', [{ name: encodeToolName('own-flows', 'helper'), args: { input: 'question by app' } }]);
    await jim.flujo.ai.goOn('question by app', 'Seven.');
    await jim.flujo.ai.goOn('Seven.');
    expect(await running).toMatchObject({ status: 'completed' });
  });

  it('passes as a model of /v1', async () => {
    const running = start(await automation('by-model', { ...alone, flowId: 'asks-by-model' }));
    await jim.flujo.ai.goOn('You are Helper.', 'Seven.');
    expect(await running).toMatchObject({ status: 'completed', outputText: expect.stringContaining('Seven.') });
  });

  it('waits with a made-up mark, and with the mark of a run that ended', async () => {
    const { passOfThisWork, runWithPass } = jim.flujo.part<typeof import('@/backend/execution/flow/runBarrier')>('backend/execution/flow/runBarrier');
    expect(runWithPass('made-up', passOfThisWork)).toBeUndefined();
    const { withWorkspaceRunAdmission } = jim.flujo.part<typeof import('@/backend/execution/flow/runTurn')>('backend/execution/flow/runTurn');
    const old = await withWorkspaceRunAdmission({ runId: 'ended', superExclusive: true }, async () => passOfThisWork()!);
    expect(old).toHaveLength(32);

    const running = start(await automation('not-by-others', alone));
    await isAskedAbout('work of not-by-others');
    const answers = ['made-up', old].map((mark, index) =>
      ask({ messages: [{ role: 'user', content: `stranger ${index}` }] }, { [CALL_HEADER]: mark }));
    const tool = fetch('/mcp-flows', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'helper', arguments: { input: 'stranger 2' }, _meta: { flujo: { runPass: old } } } }),
    });
    const { heldBackWaiters } = jim.flujo.part<typeof import('@/backend/execution/flow/runBarrier')>('backend/execution/flow/runBarrier');
    await waitUntil(() => heldBackWaiters() === 3, { waitingFor: 'all three calls to wait behind the automation' });
    expect(jim.flujo.ai.isThinkingAbout('stranger')).toBe(false);
    await jim.flujo.ai.goOn('work of not-by-others');
    await running;
    for (const index of [0, 1, 2]) await jim.flujo.ai.goOn(`stranger ${index}`);
    expect((await Promise.all([...answers, tool])).map(({ status }) => status)).toEqual([200, 200, 200]);
  });
});

it('gives its helper a place at once, however many chats wait for one', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_WORKSPACE_RUNS = '3';
  try {
    const running = start(await automation('needs-places', { ...alone, flowId: 'asks-by-model' }));
    await isAskedAbout('You are Helper.');
    const { getFlowRunAdmissionDiagnostics } = jim.flujo.part<typeof import('@/backend/execution/flow/runAdmission')>('backend/execution/flow/runAdmission');
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(2);
    await jim.flujo.ai.goOn('You are Helper.', 'Seven.');
    await running;

    const second = start(await automation('needs-places-again', { ...alone, flowId: 'asks-by-app' }));
    await isAskedAbout('work of needs-places-again');
    const waiting = [0, 1, 2, 3].map(index => ask({ messages: [{ role: 'user', content: `waiting ${index}` }] }));
    const { heldBackWaiters } = jim.flujo.part<typeof import('@/backend/execution/flow/runBarrier')>('backend/execution/flow/runBarrier');
    await waitUntil(() => heldBackWaiters() === 4,
      { waitingFor: 'the four chats to wait behind the automation' });
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
    const { encodeToolName } = jim.flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
    await jim.flujo.ai.goOn('work of needs-places-again', [{ name: encodeToolName('own-flows', 'helper'), args: { input: 'the helper of it' } }]);
    await jim.flujo.ai.goOn('the helper of it');
    jim.flujo.ai.finishAll();
    await second;
    expect((await Promise.all(waiting)).map(({ status }) => status)).toEqual([200, 200, 200, 200]);
  } finally {
    delete process.env.FLUJO_RUN_ADMISSION_MAX_WORKSPACE_RUNS;
  }
});

describe.each(['a plain agent', 'an agent with memory'])('while %s works alone', kind => {
  const withMemory = kind === 'an agent with memory';
  const name = withMemory ? 'Cleaning by Jim' : 'Cleaning';
  let first: Promise<unknown>;
  let holder: PlannedExecution;
  beforeEach(async () => {
    const jimSetup = withMemory ? await jim.newJim('alone', { autonomyLevel: 'locked' }) : undefined;
    holder = await automation(name, { ...alone, ...jimSetup ? { personaId: jimSetup.answerer.id, flowId: 'agent' } : {} });
    first = start(holder);
    await isAskedAbout(`work of ${name}`);
  });
  const end = async () => {
    await jim.flujo.ai.goOn(`work of ${name}`);
    await first;
  };

  it('a new chat and an old one say what they wait for, and go on by themselves', async () => {
    const suffix = withMemory ? 'memory' : 'plain';
    const [fresh, old] = [`new-${suffix}`, `old-${suffix}`];
    await jim.flujo.api().sendMessage(fresh, { clientId: 'one', text: `new question ${suffix}`, when: 'after', setup: realSetup });
    expect(await rowOf(fresh)).toMatchObject({ title: `new question ${suffix}` });
    await waitUntil(async () => (await rowOf(fresh))?.waitsForAutomation === name, { waitingFor: 'the row to say what the chat waits for' });
    expect(await rowOf(fresh)).toMatchObject({ status: 'running' });
    expect((await jim.flujo.api().openChat(fresh, {})).run).toMatchObject({ waitsFor: 'automation', automation: name });
    await end();
    await jim.flujo.ai.goOn(`new question ${suffix}`);
    await waitUntil(async () => (await rowOf(fresh))?.status === 'completed');

    first = start(holder);
    await isAskedAbout(`work of ${name}`);
    await jim.flujo.api().sendMessage(fresh, { clientId: 'two', text: `second question ${old}`, when: 'after' });
    await waitUntil(async () => (await rowOf(fresh))?.waitsForAutomation === name);
    expect(await rowOf(fresh)).toMatchObject({ status: 'running' });
    await end();
    await jim.flujo.ai.goOn(`second question ${old}`);
    await waitUntil(async () => (await rowOf(fresh))?.status === 'completed');
    expect(await rowOf(fresh)).not.toHaveProperty('waitsForAutomation');
  });

  it('another automation waits, says for whom, and does not count as working', async () => {
    const other = await automation(`Other beside ${name}`);
    const running = start(other);
    await waitUntil(async () => (await statusOf(other)).waitsForExclusive === true, { waitingFor: 'the other automation to wait' });
    expect(await statusOf(other)).toMatchObject({ running: false, blockedByExclusive: true, exclusiveHolderId: holder.id, exclusiveHolderName: name });
    expect(await statusOf(holder)).toMatchObject({ running: true, blockedByExclusive: false, waitsForExclusive: false });
    await end();
    await isAskedAbout(`work of Other beside ${name}`);
    expect(await statusOf(other)).toMatchObject({ running: true, blockedByExclusive: false, waitsForExclusive: false });
    await jim.flujo.ai.goOn(`work of Other beside ${name}`);
    expect(await running).toMatchObject({ status: 'completed' });
  });
});

it('a chat that an EMERGENCY automation ended says so and names it', async () => {
  await jim.flujo.api().sendMessage('cut-short', { clientId: 'one', text: 'a long work', when: 'after', setup: realSetup });
  await isAskedAbout('a long work');
  const running = start(await automation('Fire drill', { emergency: true }));
  await jim.flujo.ai.goOn('work of Fire drill');
  await running;
  await waitUntil(async () => (await rowOf('cut-short'))?.recovery?.classification === 'cancelled');
  expect((await rowOf('cut-short'))!.recovery!.failure!.automation).toMatchObject({ name: 'Fire drill' });
});

describe('an EMERGENCY automation of an agent with memory that also works alone', () => {
  const emergency = { ...alone, emergency: true } as const;

  it('begins before anything that waits', async () => {
    const { answerer } = await jim.newJim('emergency', { autonomyLevel: 'locked' });
    await jim.flujo.api().sendMessage('ended', { clientId: 'one', text: 'ended by it', when: 'after', setup: realSetup });
    await isAskedAbout('ended by it');
    const running = start(await automation('Flood', { ...emergency, personaId: answerer.id, flowId: 'agent' }));
    const barrier = jim.flujo.part<typeof import('@/backend/execution/flow/runBarrier')>('backend/execution/flow/runBarrier');
    await waitUntil(() => barrier.isHeldBack(), { waitingFor: 'the emergency to hold others back' });
    const began: string[] = [];
    const stranger = barrier.waitForWorkspaceRunAdmission().then(() => { began.push('stranger'); });
    await isAskedAbout('work of Flood');
    expect(began).toEqual([]);
    await jim.flujo.ai.goOn('work of Flood');
    await running;
    await stranger;
  });

  it('lets the others go on when it cannot begin', async () => {
    jim.setup = await jim.newJim('switched-off', { autonomyLevel: 'locked' });
    await jim.turn('disabled');
    const running = start(await automation('Nobody there', { ...emergency, personaId: jim.setup.answerer.id }));
    await jim.flujo.api().sendMessage('goes-on', { clientId: 'one', text: 'after the failure', when: 'after', setup: realSetup });
    await jim.flujo.ai.goOn('after the failure');
    await jim.turn('idle');
    await jim.flujo.ai.goOn('work of Nobody there');
    await running;
  });
});
