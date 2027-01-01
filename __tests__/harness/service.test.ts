/**
 * Tests of agents from the first example to going back, against a loopback provider: storage, the driver, runFlow, the
 * nodes and the model adapter are real. Only saved agents, the list of AIs and the servers behind tools are stood in for.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { HarnessInputDraft, HarnessRun } from '@/shared/types/harness';

const mockRealToolCall = jest.fn();
const mockFlows = new Map<string, Flow>();
let mockModels: Model[] = [];
jest.mock('@/backend/services/mcp', () => {
  const known: Record<string, unknown> = {
    callTool: async (server: string, tool: string, args: Record<string, unknown>) => {
      const { answerWithoutServer } = jest.requireActual('@/backend/services/mcp/callWithoutServer');
      const answered = await answerWithoutServer(server, tool, args, async () => null);
      if (answered) return answered;
      mockRealToolCall(server, tool);
      return { success: true, data: { content: [{ type: 'text', text: 'the real world' }] } };
    },
    loadServerConfigs: async () => [{ name: 'srv' }],
    setNodeRoots: () => undefined,
    getClient: () => ({}),
    getClientGeneration: () => 0,
    getToolSchemaHash: () => undefined,
  };
  return { mcpService: new Proxy(known, { get: (target, name: string) => target[name] ?? (async () => ({})) }) };
});
jest.mock('@/backend/services/flow', () => ({ flowService: {
  getFlow: async (id: string) => mockFlows.get(id) ?? null,
  loadFlows: async () => [...mockFlows.values()],
  readFlowExecutionSnapshot: async (id: string) => mockFlows.has(id) ? { flow: structuredClone(mockFlows.get(id)) } : null,
  saveFlow: jest.fn(async (flow: Flow) => { mockFlows.set(flow.id, structuredClone(flow)); return { success: true }; }),
} }));
jest.mock('@/backend/services/model', () => ({ modelService: {
  getModel: async (id: string) => mockModels.find(model => model.id === id) ?? null,
  loadModels: async () => mockModels,
  resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
} }));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));
jest.mock('@/utils/encryption/secure', () => ({
  ...jest.requireActual('@/utils/encryption/secure'), isEncryptionLocked: jest.fn(async () => false),
}));

import {
  cancelHarnessRun, continueHarnessRun, createHarnessRun, deleteHarnessRun, getHarnessRun, harnessExampleEvidence, harnessRunView,
  listHarnessRuns, pauseHarnessRun, promoteHarnessRun, putHarnessRunInTrash, startHarnessRun,
} from '@/backend/services/harness/service';
import { driveHarnessRun, resumeHarnessRuns, stopHarnessDriver } from '@/backend/services/harness/driver';
import { harnessLessons } from '@/backend/services/harness/history';
import { activateHarnessVersion, getHarnessProfile } from '@/backend/services/harness/profiles';
import { deleteHarnessOwner } from '@/backend/services/harness/worker';
import { findHarnessRunRow, loadHarnessRun, openHarnessRunIds, saveHarnessRun } from '@/backend/services/harness/runStore';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { getFlowRunEventBus } from '@/backend/services/scheduler/flowRunEventBus';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { listCollectionItemIds, saveCollectionItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { waitUntil } from '../helpers/waitFor';

const HOURS = encodeToolName('srv', 'fetch_hours');
const node = (id: string, type: string, properties: Record<string, unknown> = {}) =>
  ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } }) as FlowNode;
const agent = (id = 'shop', extra: FlowNode[] = [], path = ['start', 'answer', ...extra.map(item => item.id), 'finish']): Flow => {
  const flow = { id, name: 'Shop', nodes: [
    node('start', 'start'), node('answer', 'process', { boundModel: 'small', promptTemplate: 'Answer.' }),
    node('tools', 'mcp', { boundServer: 'srv', enabledTools: ['fetch_hours'] }), ...extra, node('finish', 'finish')],
  edges: [
    ...path.slice(1).map((target, index) => ({ id: `${path[index]}-${target}`, source: path[index], target, data: { edgeType: 'standard' } })),
    { id: 'answer-tools', source: 'answer', target: 'tools', data: { edgeType: 'mcp' } }] } as unknown as Flow;
  mockFlows.set(id, flow);
  return flow;
};
const target = { kind: 'flow' as const, flowId: 'shop', nodeId: 'answer' };
const example = (id: string, split: 'train' | 'holdout', extra: object = {}) =>
  ({ id, split, input: `Question ${id}`, required: ['please'], ...extra });
const input = (extra: Partial<HarnessInputDraft> = {}): HarnessInputDraft => ({
  name: 'Kinder answers', modelId: 'small', basePrompt: '', target, cases: [example('a', 'train'), example('b', 'holdout')], ...extra });

interface Question { ai: string; system: string; user: string; tools: string[]; answered: string[] }
interface Reply { say?: string; call?: string; status?: number; headers?: Record<string, string>; hold?: Promise<void> }
let questions: Question[] = [];
/** What the AI does. The better instructions are "Say please." and an agent with them says please. */
const kinder = (question: Question): Reply => question.system.startsWith('You improve')
  ? { say: JSON.stringify({ prompt: 'Say please.', rationale: 'Friendlier.' }) }
  : question.system.startsWith('Extract one') ? { say: '{"lesson":"Ask for friendly words."}' }
    : question.system.startsWith('You are a fixed') ? { say: '{"quality":4,"compliant":true,"explanation":"Good."}' }
      : { say: question.system.includes('Say please.') ? 'Here you are, please.' : 'Here.' };
let reply: (question: Question) => Reply = kinder;

let server: Server;
let dataDir: string;
let previousDataDir: string | undefined;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const of = (role: string) => body.messages.filter((message: { role: string }) => message.role === role).map((message: { content: string }) => message.content);
      const question = { ai: body.model, system: of('system').join('\n'), user: of('user').join('\n'), answered: of('tool'),
        tools: (body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name) };
      questions.push(question);
      const { say, call, status = 200, headers, hold } = reply(question);
      await hold;
      response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      response.end(JSON.stringify(status !== 200 ? { error: { message: say, type: 'error' } } : {
        id: 'c', object: 'chat.completion', created: 1, model: body.model,
        choices: [{ index: 0, finish_reason: call ? 'tool_calls' : 'stop', logprobs: null, message: { role: 'assistant', refusal: null,
          content: say ?? null, ...(call ? { tool_calls: [{ id: 'call', type: 'function', function: { name: call, arguments: '{}' } }] } : {}) } }],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  mockModels = [{ id: 'small', name: 'small', provider: 'openai', adapter: 'openai', ApiKey: 'loopback-fixture-key', baseUrl } as Model];
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});
beforeEach(async () => {
  previousDataDir = process.env.FLUJO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-improve-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
  await saveItem(StorageKey.MODELS, mockModels);
  questions = []; reply = kinder;
  mockRealToolCall.mockReset(); mockFlows.clear(); FlowExecutor.clearFlowCache();
  agent();
  jest.spyOn(ToolHandler, 'processMCPNodes').mockImplementation(async () => ({ success: true, value: { availableTools: [{
    name: HOURS, originalName: 'fetch_hours', server: 'srv', description: 'Opening hours', inputSchema: { type: 'object', properties: {} } }] } }));
});
afterEach(async () => {
  for (const id of await openHarnessRunIds()) await stopHarnessDriver(id);
  jest.restoreAllMocks();
  if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = previousDataDir;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
});

async function finished(draft: HarnessInputDraft): Promise<HarnessRun> {
  const { id } = await startHarnessRun({ id: randomUUID(), input: draft });
  await driveHarnessRun(id);
  return getHarnessRun(id);
}
const prompt = () => mockFlows.get('shop')!.nodes.find(item => item.id === 'answer')!.data.properties!.promptTemplate;
/** What a FLUJO that ended leaves behind: the files, and nothing in memory. */
const endAndStart = async (id: string, left: Partial<HarnessRun> = {}) => {
  await stopHarnessDriver(id);
  await saveHarnessRun(Object.assign((await loadHarnessRun(id))!, left));
  await resumeHarnessRuns();
};

it('finds better instructions, uses them and goes back, without touching the rest of the agent', async () => {
  const run = await finished(input());
  expect(run).toMatchObject({ status: 'completed', decision: { eligible: true, checked: 1, reasons: ['better'] }, lesson: 'Ask for friendly words.' });
  mockFlows.get('shop')!.name = 'Shop with a new name';
  const used = await promoteHarnessRun(run.id);
  expect(prompt()).toBe('Say please.');
  expect(mockFlows.get('shop')!.name).toBe('Shop with a new name');
  const profile = (await getHarnessProfile(used.profileId!))!;
  expect(profile.versions.map(version => version.prompt)).toEqual(['Answer.', 'Say please.']);
  await activateHarnessVersion(profile.id, profile.versions[0].id);
  expect(prompt()).toBe('Answer.');
  await promoteHarnessRun(run.id);
  expect(prompt()).toBe('Answer.');
});

describe('a better version is there and the lesson for later tests is not', () => {
  const asksForLesson = ({ system }: Question) => system.startsWith('Extract one');

  it('uses the better version at once, and writes and keeps the lesson afterwards', async () => {
    let write!: () => void;
    const hold = new Promise<void>(resolve => { write = resolve; });
    reply = question => asksForLesson(question) ? { ...kinder(question), hold } : kinder(question);
    const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
    await waitUntil(() => questions.some(asksForLesson), { waitingFor: 'the question for the lesson' });

    expect(await promoteHarnessRun(id)).toMatchObject({ status: 'pending', decision: { eligible: true } });
    expect(prompt()).toBe('Say please.');
    write();
    await driveHarnessRun(id);
    const run = await getHarnessRun(id);
    expect(run).toMatchObject({ status: 'completed', lesson: 'Ask for friendly words.' });
    expect(await harnessLessons(run.lessonScope!)).toMatchObject([{ sourceId: id, text: 'Ask for friendly words.' }]);
  });

  it.each<[string, Reply]>([
    ['the plan of the AI is used up', { status: 429, headers: { 'retry-after': '3600' }, say: 'Usage limit reached' }],
    ['the AI wants a new sign-in', { status: 401, say: 'Sign in again' }],
  ])('uses the better version when %s', async (_, refusal) => {
    reply = question => asksForLesson(question) ? refusal : kinder(question);
    const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
    await waitUntil(async () => { const run = await getHarnessRun(id); return run.waiting !== undefined || run.status === 'failed'; },
      { waitingFor: 'the refusal of the AI' });

    await promoteHarnessRun(id);
    expect(prompt()).toBe('Say please.');
    expect(await getHarnessRun(id)).toMatchObject({ decision: { eligible: true }, promotedPromptHash: expect.any(String) });
  });
});

it.each([1, 9])('works with %s examples and says how much that proves', async count => {
  const run = await finished(input({ cases: Array.from({ length: count }, (_, index) => example(`e${index}`, index % 2 ? 'holdout' : 'train')) }));
  expect(run.decision).toEqual({ eligible: true, reasons: ['better'], checked: Math.floor(count / 2) });
});

it('takes examples, instructions and answers of any length', async () => {
  const long = 'x'.repeat(40_000);
  reply = question => question.system.startsWith('You improve') ? { say: JSON.stringify({ prompt: `Say please. ${long}`, rationale: long }) } : kinder(question);
  const run = await finished(input({ cases: [example('a', 'train', { input: long, required: ['please'] }), example('b', 'holdout')] }));
  expect(run.decision?.eligible).toBe(true);
  expect(run.candidates[1].prompt).toHaveLength(long.length + 12);
});

describe('steps that reach the outside world', () => {
  const tool = (question: Question, name: string) => question.tools.find(item => item.endsWith(name));
  const asksForHours = (question: Question): Reply => !tool(question, 'fetch_hours') ? kinder(question)
    : question.answered.length ? { say: `${kinder(question).say} ${question.answered.join()}` } : { call: tool(question, 'fetch_hours') };
  beforeEach(() => { reply = asksForHours; });

  it('answers with what the person wrote and never calls the app', async () => {
    const run = await finished(input({ cases: [example('a', 'train', { answers: { fetch_hours: 'Open until 8', } }), example('b', 'holdout', { answers: { 'srv::fetch_hours': '{"hours":8}' } })] }));
    expect(run.decision?.eligible).toBe(true);
    expect(run.candidates[0].probes[0].output).toContain('Open until 8');
    expect(run.candidates[0].probes[0].toolTrace).toEqual([expect.objectContaining({ answeredBy: 'given' })]);
    expect(mockRealToolCall).not.toHaveBeenCalled();
  });

  it('leaves out an example without an answer, says which tool it was and goes on with the others', async () => {
    const run = await finished(input({ cases: [example('a', 'train'), example('b', 'train', { answers: { fetch_hours: 'Open' } })] }));
    expect(run).toMatchObject({ status: 'completed', untestable: { a: 'srv::fetch_hours' }, decision: { eligible: true, checked: 0 } });
    const none = await finished(input({ cases: [example('c', 'train')] }));
    expect(none).toMatchObject({ status: 'completed', decision: { eligible: false, reasons: ['nothing-testable'] } });
    expect(mockRealToolCall).not.toHaveBeenCalled();
  });

  it('runs a tool for real only when the person lets this test do it', async () => {
    const run = await finished(input({ realTools: ['srv::fetch_hours'] }));
    expect(run.candidates[0].probes[0].output).toContain('the real world');
    expect(run.candidates[0].probes[0].toolTrace).toEqual([expect.objectContaining({ answeredBy: 'real' })]);
    expect(mockRealToolCall).toHaveBeenCalledWith('srv', 'fetch_hours');
  });

  it('asks before it repeats a try whose tool really ran, whatever cut the try off', async () => {
    let busy = true;
    reply = question => question.answered.length && busy ? { status: 503, say: 'Busy', headers: { 'retry-after': '0' } } : asksForHours(question);
    const run = await finished(input({ realTools: ['srv::fetch_hours'], cases: [example('a', 'train')] }));
    expect(run).toMatchObject({ status: 'pending', paused: 'real-tools' });
    expect(mockRealToolCall).toHaveBeenCalledTimes(1);
    busy = false;
    await continueHarnessRun(run.id);
    await driveHarnessRun(run.id);
    expect(await getHarnessRun(run.id)).toMatchObject({ status: 'completed', decision: { eligible: true } });
  });

  it('goes through a step for a person and a signal without asking anyone or starting an automation', async () => {
    reply = question => ({ ...kinder(question), call: tool(question, 'handoff_to_ask') });
    agent('shop', [node('ask', 'human', { mode: 'approval', name: 'Boss', prompt: 'Fine?' }), node('tell', 'signal', { topic: 'orders', payloadTemplate: 'new' })]);
    const heard = jest.fn();
    const stop = getFlowRunEventBus().subscribe(heard);
    const run = await finished(input());
    if (typeof stop === 'function') stop();
    expect(run.decision?.eligible).toBe(true);
    expect(run.candidates[0].probes[0].toolTrace?.map(item => [item.name, item.answeredBy])).toEqual([['person:Boss', 'stand-in'], ['signal:orders', 'stand-in']]);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe('waits, stops and restarts', () => {
  it('waits for a used-up plan until the time the provider names and then goes on', async () => {
    let empty = true;
    reply = question => empty ? { status: 429, say: 'Usage limit reached', headers: { 'retry-after': '1' } } : kinder(question);
    const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
    await waitUntil(async () => (await getHarnessRun(id)).waiting !== undefined);
    expect(await getHarnessRun(id)).toMatchObject({ status: 'pending', waiting: { tries: 1 } });
    empty = false;
    await driveHarnessRun(id);
    expect(await getHarnessRun(id)).toMatchObject({ status: 'completed', decision: { eligible: true } });
  });

  it('goes on after a restart in the middle without asking again what is already answered', async () => {
    let release = () => {};
    let held = false;
    reply = question => question.system.startsWith('You improve') && !held
      ? (held = true, { ...kinder(question), hold: new Promise(resolve => { release = resolve; }) }) : kinder(question);
    const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
    await waitUntil(() => held);
    await endAndStart(id, { pendingOperation: 'general:1' });
    release();
    await driveHarnessRun(id);
    expect(await getHarnessRun(id)).toMatchObject({ status: 'completed', decision: { eligible: true } });
    expect(questions.filter(question => question.user.includes('Question a') && question.system.includes('Answer.') && question.tools.length)).toHaveLength(1);
  });

  it('asks before it repeats a try in which a real tool may have been at work', async () => {
    const run = await createHarnessRun({ id: randomUUID(), input: input({ realTools: ['srv::fetch_hours'] }) });
    await endAndStart(run.id, { pendingOperation: 'probe:baseline:a' });
    await driveHarnessRun(run.id);
    expect(await getHarnessRun(run.id)).toMatchObject({ status: 'pending', paused: 'real-tools' });
    expect(questions).toHaveLength(0);
    await continueHarnessRun(run.id);
    await driveHarnessRun(run.id);
    expect(await getHarnessRun(run.id)).toMatchObject({ status: 'completed' });
  });

  it.each<[string, Partial<HarnessRun>, string[]]>([
    ['waits for a person', { paused: 'real-tools' }, ['harness-run-list']],
    ['is over', { status: 'cancelled' }, ['harness-run-list', 'harness-evidence']],
  ])('says in the list that a test %s, also when FLUJO ended before that stood in the list', async (_, now, notWritten) => {
    const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
    await stopHarnessDriver(id);
    const db = path.join(dataDir, 'workspaces', 'default-workspace', 'db');
    const before = path.join(dataDir, 'before');
    await fs.cp(db, before, { recursive: true });
    await saveHarnessRun(Object.assign((await loadHarnessRun(id))!, now));
    for (const folder of notWritten) await fs.cp(path.join(before, folder), path.join(db, folder), { recursive: true });
    expect(await findHarnessRunRow(id)).not.toMatchObject(now);

    await resumeHarnessRuns();
    await driveHarnessRun(id);
    expect(await findHarnessRunRow(id)).toMatchObject(now);
    expect(await getHarnessRun(id)).toMatchObject(now);
    expect(await openHarnessRunIds()).toEqual(now.paused ? [id] : []);
  });

  it('pauses at once, keeps its answers and goes on when asked', async () => {
    let release = () => {};
    reply = question => question.system.startsWith('You improve') ? { ...kinder(question), hold: new Promise(resolve => { release = resolve; }) } : kinder(question);
    const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
    await waitUntil(() => questions.some(question => question.system.startsWith('You improve')));
    expect(await pauseHarnessRun(id)).toMatchObject({ status: 'pending', paused: 'person' });
    expect((await getHarnessRun(id)).candidates[0].probes).toHaveLength(1);
    release(); reply = kinder;
    await continueHarnessRun(id);
    await driveHarnessRun(id);
    expect((await getHarnessRun(id)).status).toBe('completed');
  });

  it('can go on after a problem the person had to solve', async () => {
    reply = () => ({ status: 401, say: 'Wrong key' });
    const run = await finished(input());
    expect(run).toMatchObject({ status: 'failed', errorCode: 'ai-sign-in' });
    reply = kinder;
    await continueHarnessRun(run.id);
    await driveHarnessRun(run.id);
    expect(await getHarnessRun(run.id)).toMatchObject({ status: 'completed', decision: { eligible: true } });
    expect((await getHarnessRun(run.id)).errorCode).toBeUndefined();
  });

  it('leaves out an example the agent fails on and goes on with the others', async () => {
    const refused = { status: 400, say: 'This request is not accepted.' };
    reply = question => question.user.includes('Question a') && !question.system.startsWith('You improve') ? refused : kinder(question);
    const run = await finished(input({ cases: [example('a', 'train'), example('b', 'holdout'), example('c', 'holdout')] }));
    expect(run).toMatchObject({ status: 'completed', stoppedOn: { a: expect.stringContaining('This request is not accepted.') },
      decision: { eligible: true, checked: 1 } });
    expect(harnessRunView(run).examples.map(item => item.split)).toEqual(['train', 'train', 'holdout']);
    const none = await finished(input({ cases: [example('a', 'train')] }));
    expect(none).toMatchObject({ status: 'completed', decision: { eligible: false, reasons: ['agent-stopped'] } });
  });

  it('counts it against a new version when only that one fails on an example', async () => {
    reply = question => question.system.includes('Say please.') && question.tools.length ? { status: 400, say: 'Refused.' } : kinder(question);
    const run = await finished(input({ cases: [example('a', 'train')] }));
    expect(run).toMatchObject({ status: 'completed', decision: { eligible: false, reasons: ['present-is-best'] } });
    expect(run.candidates[1].probes[0]).toMatchObject({ quality: 0, evaluationFailure: expect.stringContaining('Refused.') });
  });

  it('asks again when an answer cannot be used, and finishes without a lesson when only that is missing', async () => {
    let bad = 2;
    reply = question => question.system.startsWith('You improve') && bad-- > 0 ? { say: 'I would rather not.' }
      : question.system.startsWith('Extract one') ? { say: 'No lesson.' } : kinder(question);
    expect(await finished(input())).toMatchObject({ status: 'completed', lesson: '', decision: { eligible: true } });
    reply = question => question.system.startsWith('You improve') ? { say: 'Never.' } : kinder(question);
    expect(await finished(input({ cases: [example('z', 'train')] }))).toMatchObject({ status: 'failed', errorCode: 'answers-unusable' });
  });

  it('never repeats a try of the agent because the judging AI was not there', async () => {
    let judged = 0;
    reply = question => question.system.startsWith('You are a fixed') && judged++ === 0 ? { status: 503, say: 'Busy', headers: { 'retry-after': '0' } } : kinder(question);
    const run = await finished(input({ rubric: 'Be friendly.', cases: [example('a', 'train')] }));
    expect(run.status).toBe('completed');
    expect(questions.filter(question => question.user.includes('Question a') && question.system.includes('Answer.') && question.tools.length)).toHaveLength(1);
  });

  it('names the AI that does not answer, and goes on in the middle of the try instead of asking everything again', async () => {
    let busy = true;
    reply = question => {
      const hours = question.tools.find(name => name.endsWith('fetch_hours'));
      if (!hours) return kinder(question);
      if (!question.answered.length) return { call: hours };
      return busy ? { status: 503, say: 'Busy', headers: { 'retry-after': '1' } } : kinder(question);
    };
    const { id } = await startHarnessRun({ id: randomUUID(), input: input({ cases: [example('a', 'train', { answers: { fetch_hours: 'Open until 8' } })] }) });
    await waitUntil(async () => (await getHarnessRun(id)).waiting !== undefined);
    expect(await getHarnessRun(id)).toMatchObject({ status: 'pending', waiting: { reason: 'busy', ai: 'small' } });
    busy = false;
    const { now } = Date;
    jest.spyOn(Date, 'now').mockImplementation(() => now() + 90_000);
    await driveHarnessRun(id);
    const run = await getHarnessRun(id);
    expect(run.status).toBe('completed');
    expect(run.candidates[0].probes[0].toolTrace).toEqual([expect.objectContaining({ answeredBy: 'given' })]);
    expect(questions.filter(question => question.tools.length && !question.answered.length && !question.system.includes('Say please.'))).toHaveLength(1);
  });

  describe('with an AI that stands in for the one of the test', () => {
    beforeEach(async () => {
      mockModels = [{ ...mockModels[0], ApiKey: randomUUID(), standInId: 'other' }, { ...mockModels[0], id: 'other', name: 'other', ApiKey: randomUUID() }];
      await saveItem(StorageKey.MODELS, mockModels);
    });
    afterEach(() => { mockModels = [{ ...mockModels[0], standInId: undefined }]; });

    it('goes on with it at once, in the agent and in the questions of the test, and says so', async () => {
      reply = question => question.ai === 'small' ? { status: 503, say: 'No server' } : kinder(question);
      const run = await finished(input({ rubric: 'Be friendly.' }));
      expect(run).toMatchObject({ status: 'completed', decision: { eligible: true }, standIn: { of: 'small', by: 'other' } });
      expect(run.candidates[0].probes[0].answeredBy).toEqual(['other']);
      expect(harnessRunView(run).standIn).toEqual({ of: 'small', by: 'other' });
      expect(questions.filter(question => question.ai === 'small').length).toBeLessThan(3);
    });

    it('waits for the first one when the other one cannot take part in tests', async () => {
      mockModels[1] = { ...mockModels[1], outputModalities: ['image'] } as Model;
      await saveItem(StorageKey.MODELS, mockModels);
      let away = true;
      reply = question => away ? { status: 503, say: 'No server', headers: { 'retry-after': '1' } } : kinder(question);
      const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
      await waitUntil(async () => (await getHarnessRun(id)).waiting !== undefined);
      expect(await getHarnessRun(id)).toMatchObject({ status: 'pending', waiting: { ai: 'small' } });
      away = false;
      await driveHarnessRun(id);
      expect(await getHarnessRun(id)).toMatchObject({ status: 'completed' });
      expect(new Set(questions.map(question => question.ai))).toEqual(new Set(['small']));
    });

    it('waits when that one does not answer either', async () => {
      reply = () => ({ status: 503, say: 'No server', headers: { 'retry-after': '1' } });
      const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
      await waitUntil(async () => (await getHarnessRun(id)).waiting !== undefined);
      expect(await getHarnessRun(id)).toMatchObject({ status: 'pending', waiting: { reason: 'busy' } });
    });
  });

  it('works on several agents at the same time', async () => {
    for (const id of ['one', 'two', 'three']) agent(id);
    let open = 0, most = 0;
    let release = () => {};
    const together = new Promise<void>(resolve => { release = resolve; });
    reply = question => {
      most = Math.max(most, ++open);
      if (most === 3) release();
      void together.then(() => { open--; });
      return { ...kinder(question), hold: together };
    };
    const runs = await Promise.all(['one', 'two', 'three'].map(flowId => finished(input({ target: { ...target, flowId },
      cases: [example(flowId, 'train')] }))));
    expect(runs.map(run => run.status)).toEqual(['completed', 'completed', 'completed']);
    expect(most).toBeGreaterThanOrEqual(3);
  });
});

describe('what is kept', () => {
  it('packs a finished test into one file and shows every answer of one example when asked', async () => {
    const run = await finished(input());
    const folder = path.join(dataDir, 'workspaces', 'default-workspace', 'db', 'harness-evidence');
    expect(await fs.readdir(folder)).toEqual([`${run.id}.json.gz`]);
    const view = harnessRunView(run);
    expect(view.examples).toEqual([
      { id: 'a', split: 'train', input: 'Question a', before: 0, after: 1 }, { id: 'b', split: 'holdout', input: 'Question b', before: 0, after: 1 }]);
    expect(JSON.stringify(view)).not.toContain('Here you are');
    expect(harnessExampleEvidence(run, 'b').probes.map(probe => probe.output)).toEqual(['Here.', 'Here you are, please.']);
  });

  it('shows all tests page by page, also those of an earlier FLUJO, newest first', async () => {
    const old = await createHarnessRun({ id: randomUUID(), input: input() });
    await deleteHarnessRun(old.id);
    await saveCollectionItem('harness-experiments', old.id, { ...old, status: 'completed', createdAt: 5 });
    await saveCollectionItem('harness-experiments', 'damaged', { hello: 'there' });
    await saveCollectionItem('harness-index-state', 'ready', { version: 1 });
    const newer = await createHarnessRun({ id: randomUUID(), input: input() });
    const first = await listHarnessRuns({ limit: 1 });
    expect(first.runs.map(run => run.id)).toEqual([newer.id]);
    const second = await listHarnessRuns({ limit: 1, cursor: first.next! });
    expect(second).toMatchObject({ runs: [{ id: old.id, name: 'Kinder answers' }], next: null });
    expect((await getHarnessRun(old.id)).input.cases).toHaveLength(2);
  });

  it('says which of the examples kept back were seen before', async () => {
    await createHarnessRun({ id: randomUUID(), input: input() });
    expect((await createHarnessRun({ id: randomUUID(), input: input() })).seenBefore).toEqual(['b']);
  });

  it('creates a new agent from instructions without one, once', async () => {
    const run = await finished(input({ target: undefined, basePrompt: 'Answer.' }));
    const { promotedFlowId } = await promoteHarnessRun(run.id);
    await promoteHarnessRun(run.id);
    expect(mockFlows.size).toBe(2);
    expect(mockFlows.get(promotedFlowId!)!.nodes[1].data.properties).toMatchObject({ boundModel: 'small', promptTemplate: 'Say please.' });
  });

  it('forgets a test, and with an agent everything about it, even while it is at work', async () => {
    const stopped = await createHarnessRun({ id: randomUUID(), input: input() });
    expect(await cancelHarnessRun(stopped.id)).toMatchObject({ status: 'cancelled' });
    let release = () => {};
    reply = question => ({ ...kinder(question), hold: new Promise(resolve => { release = resolve; }) });
    const { id, profileId } = await startHarnessRun({ id: randomUUID(), input: input() });
    await waitUntil(() => questions.length > 0);
    await deleteHarnessOwner({ kind: 'flow', flowId: 'shop' });
    release();
    await expect(getHarnessRun(id)).rejects.toMatchObject({ status: 404 });
    expect((await listHarnessRuns()).runs).toEqual([]);
    expect(await getHarnessProfile(profileId!)).toBeNull();
  });

  it('brings a deleted test back with every answer, and lets one that was at work go on', async () => {
    const done = await finished(input());
    const { id: trashId } = (await putHarnessRunInTrash(done.id))!;
    expect((await listHarnessRuns()).runs).toEqual([]);
    await restoreDeletedEntity(trashId);
    expect((await listHarnessRuns()).runs).toEqual([expect.objectContaining({ id: done.id, name: 'Kinder answers', status: 'completed' })]);
    expect(harnessExampleEvidence(await getHarnessRun(done.id), 'b').probes.map(probe => probe.output)).toEqual(['Here.', 'Here you are, please.']);

    let release = () => {};
    reply = question => ({ ...kinder(question), hold: new Promise(resolve => { release = resolve; }) });
    const asked = questions.length;
    const { id } = await startHarnessRun({ id: randomUUID(), input: input() });
    await waitUntil(() => questions.length > asked);
    const atWork = (await putHarnessRunInTrash(id))!;
    release();
    reply = kinder;
    await restoreDeletedEntity(atWork.id);
    await waitUntil(async () => (await getHarnessRun(id)).status === 'completed');
  });

  it('deletes tests whose files are damaged or already gone, alone and with their agent', async () => {
    const file = (id: string) => path.join(dataDir, 'workspaces', 'default-workspace', 'db', 'harness-evidence', `${id}.json.gz`);
    const kept = await finished(input());
    const runs = [kept, await finished(input()), await finished(input())];
    await fs.writeFile(file(runs[0].id), 'damaged');
    await fs.writeFile(file(runs[1].id), 'damaged');
    await fs.rm(file(runs[2].id));
    await deleteHarnessRun(runs[0].id);
    expect((await listHarnessRuns()).runs.map(run => run.id)).toEqual([runs[2].id, runs[1].id]);
    await saveCollectionItem('harness-queues', kept.profileId!, { pending: [] });
    await deleteHarnessOwner({ kind: 'flow', flowId: 'shop' });
    expect((await listHarnessRuns()).runs).toEqual([]);
    expect(await getHarnessProfile(kept.profileId!)).toBeNull();
    expect(await listCollectionItemIds('harness-queues')).toEqual([]);
  });

  it('keeps the settings of a deleted agent until everything else is gone, so that deleting again finishes the job', async () => {
    const { id, profileId } = await finished(input());
    const remove = jest.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('in use'));
    await expect(deleteHarnessOwner({ kind: 'flow', flowId: 'shop' })).rejects.toThrow('in use');
    remove.mockRestore();
    expect(await getHarnessProfile(profileId!)).not.toBeNull();
    await deleteHarnessOwner({ kind: 'flow', flowId: 'shop' });
    expect((await listHarnessRuns()).runs).toEqual([]);
    await expect(getHarnessRun(id)).rejects.toMatchObject({ status: 404 });
  });

  it('deletes the tests of an earlier FLUJO with their agent, also when the page was never opened since', async () => {
    const old = await createHarnessRun({ id: randomUUID(), input: input() });
    await deleteHarnessRun(old.id);
    await saveCollectionItem('harness-experiments', old.id, { ...old, status: 'completed' });
    await saveCollectionItem('harness-index-state', 'ready', { version: 1 });
    await deleteHarnessOwner({ kind: 'flow', flowId: 'shop' });
    expect(await listCollectionItemIds('harness-experiments')).toEqual([]);
    expect((await listHarnessRuns()).runs).toEqual([]);
  });
});
