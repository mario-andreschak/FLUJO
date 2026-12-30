/**
 * The Ultracode engine (#1706) with the real QuickJS sandbox and stand-in
 * helpers: the workflow API, parallel() and pipeline(), the run log and
 * resume, replay guards, waiting, stalled helpers, usage limits and schema
 * answers.
 */
let workflowSaveFailure: Error | undefined;
const mockSaveCollectionItem = jest.fn(async (collection: string, id: string, value: unknown) => {
  if (collection === 'conversation-workflows' && workflowSaveFailure) throw workflowSaveFailure;
  await jest.requireActual('@/utils/storage/backend').saveCollectionItem(collection, id, value);
});
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  saveCollectionItem: (...args: unknown[]) => mockSaveCollectionItem(...args as [string, string, unknown]),
}));
const tasks = new Map<string, Record<string, unknown>>();
jest.mock('@/backend/services/subflowTasks', () => ({
  createTask: jest.fn(async (input: Record<string, unknown>) => {
    const taskId = `task-${tasks.size + 1}`;
    const record = { ...input, taskId, status: 'working' };
    tasks.set(taskId, record);
    return record;
  }),
  getTask: jest.fn(async (id: string) => tasks.get(id) ?? null),
  patchTask: jest.fn(async (id: string, patch: Record<string, unknown>) => {
    const next = { ...tasks.get(id), ...patch };
    tasks.set(id, next);
    return next;
  }),
}));
const startHelper = jest.fn();
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({ startHelper: (...args: unknown[]) => startHelper(...args) }));
const deliver = jest.fn(async (..._args: unknown[]) => true);
jest.mock('@/backend/execution/flow/ultracode/workflowDelivery', () => ({ deliverWorkflowResult: (...args: unknown[]) => deliver(...args) }));
const events: Array<Record<string, unknown>> = [];
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { emit: (_conversationId: string, event: Record<string, unknown>) => { events.push(event); }, emitterFor: () => () => undefined },
}));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: jest.fn(async () => undefined) }));
let owner = 'owner-now';
jest.mock('@/backend/execution/flow/runOwner', () => ({ recoveryOwnerId: () => owner }));
const mockApp = { generation: 1, schema: { type: 'object' }, callTool: jest.fn(async () => ({ success: true, data: { content: [{ type: 'text', text: 'sent' }] } })) };
jest.mock('@/backend/services/mcp', () => ({ mcpService: {
  callTool: (...args: unknown[]) => mockApp.callTool(...args as []),
  connectServer: async () => ({ success: true }),
  getClient: () => ({}),
  getClientGeneration: () => mockApp.generation,
  getToolSchemaHash: () => undefined,
  listServerTools: async () => ({ tools: [{ name: 'send_it', inputSchema: mockApp.schema }] }),
  loadServerConfigs: async () => [],
} }));
jest.mock('@/backend/execution/flow/subflowCommunication', () => ({ publishSubflowCompletion: jest.fn() }));

import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setAgentCapacitySettings } from '@/backend/execution/flow/agentCapacityNow';
import { runBackgroundChildJob } from '@/backend/execution/flow/backgroundChildJob';
import { backgroundPlaceDiagnostics } from '@/backend/execution/flow/backgroundPlaces';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import {
  waitForWorkflowRun,
  continueWorkflowRun,
  getWorkflowRun,
  holdWorkflowsOfDeletedChats,
  pauseWorkflowRun,
  resumeInterruptedWorkflowRuns,
  resumeWorkflowsOfRestoredChats,
  startWorkflowRun,
  stopWorkflowHelper,
  stopWorkflowRun,
  workflowsGoOnAt,
} from '@/backend/execution/flow/ultracode/workflowEngine';
import { hashSchema } from '@/backend/execution/flow/handlers/toolNamespace';
import { usageLimitResetAt } from '@/backend/execution/flow/retryAfter';
import { createLiveToolApproval } from '@/backend/execution/flow/toolApprovalGate';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { loadWorkflowRun, saveWorkflowRun } from '@/backend/execution/flow/ultracode/workflowRunLog';
import { mcpService } from '@/backend/services/mcp';
import { currentStarter, runForAutomationStarter } from '@/backend/services/accounts/context';
import { linkedMachineMark, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { createTask, patchTask } from '@/backend/services/subflowTasks';
import type { SharedState } from '@/backend/execution/flow/types';
import type { HelperRequest, HelperResult } from '@/backend/execution/flow/helperAgents/startHelper';
import { loadCollectionItem } from '@/utils/storage/backend';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { nextTurn, waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

const done = (text: string, extra: Partial<HelperResult> = {}): HelperResult => ({
  status: 'completed', text, childConversationId: `child-${text}`, usage: { inputTokens: 10, outputTokens: 5 }, ...extra,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const until = (condition: () => boolean | Promise<boolean>) => waitUntil(condition);

async function run(script: string, args?: unknown) {
  const started = await startWorkflowRun({ conversationId: 'chat', script, args });
  if (!started.ok) throw new Error(started.error);
  await waitForWorkflowRun(started.run.runId);
  return (await getWorkflowRun(started.run.runId))!;
}

const promptsAsked = () => startHelper.mock.calls.map(([request]) => (request as HelperRequest).prompt);

beforeEach(async () => {
  await rm(path.join(getWorkspaceDbDir(), 'conversation-workflows'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  tasks.clear();
  events.length = 0;
  startHelper.mockReset();
  deliver.mockClear();
  owner = 'owner-now';
  workflowSaveFailure = undefined;
  mockSaveCollectionItem.mockClear();
  getConversationStates().clear();
  getConversationStates().set('chat', { conversationId: 'chat', status: 'completed', messages: [], flowId: 'f' } as unknown as SharedState);
});

describe('the workflow API', () => {
  it('keeps a finished result pending and visible until its run log is saved', async () => {
    const helper = deferred<HelperResult>();
    startHelper.mockReturnValue(helper.promise);
    const started = await startWorkflowRun({
      conversationId: 'chat',
      script: `export const meta = { name: 'Durable result' };\nreturn await agent('work');`,
    });
    if (!started.ok) throw new Error(started.error);
    await until(() => startHelper.mock.calls.length === 1);

    workflowSaveFailure = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    helper.resolve(done('kept result'));
    await until(async () => (await getWorkflowRun(started.run.runId))?.saveProblem === 'full');

    expect(await getWorkflowRun(started.run.runId)).toMatchObject({ status: 'running', saveProblem: 'full' });
    expect(events.some(event => event.change === 'finished')).toBe(false);

    workflowSaveFailure = undefined;
    await waitForWorkflowRun(started.run.runId);
    expect(await getWorkflowRun(started.run.runId)).toMatchObject({ status: 'completed', result: 'kept result' });
    expect(events.filter(event => event.change === 'finished')).toHaveLength(1);
  });

  it('runs helpers with agent(), returns the script result and hands it to the chat', async () => {
    startHelper.mockImplementation(async (request: HelperRequest) => done(`answer to ${request.prompt}`));
    const view = await run(`export const meta = { name: 'Two helpers', phases: [{ title: 'Ask' }] };
phase('Ask');
log('starting', { n: args.n });
log('x'.repeat(50_000) + ' the end');
const a = await agent('first', { label: 'One' });
const b = await agent('second');
return { a, b, spent: budget.spent(), total: budget.total };`, { n: 2 });
    expect(view).toMatchObject({ status: 'completed', helperCount: 2, enteredPhases: ['Ask'], usage: { inputTokens: 20, outputTokens: 10 } });
    expect(view.result).toEqual({ a: 'answer to first', b: 'answer to second', spent: 30, total: null });
    expect(view.helpers.map((helper) => [helper.label, helper.phase, helper.state])).toEqual([['One', 'Ask', 'completed'], [undefined, 'Ask', 'completed']]);
    expect(view.logs.map((line) => line.message)).toContain('starting {"n":2}');
    expect(view.logs.some((line) => line.message.endsWith(' the end'))).toBe(true);
    const request = startHelper.mock.calls[0][0] as HelperRequest;
    expect(request).toMatchObject({ parentConversationId: 'chat', prompt: 'first', label: 'One', deliverToParent: false });
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ runId: view.runId, status: 'completed' }));
    expect(events.map((event) => event.change)).toEqual(expect.arrayContaining(['started', 'phase', 'log', 'helper', 'finished']));
    expect(tasks.get('task-1')).toMatchObject({ status: 'completed', flowName: 'Workflow: Two helpers' });
  });

  it('gives null for a failed helper, in parallel() as well', async () => {
    startHelper.mockImplementation(async (request: HelperRequest) => request.prompt === 'bad'
      ? { status: 'failed', error: 'boom', childConversationId: 'c-bad' }
      : done(request.prompt));
    const view = await run(`export const meta = { name: 'Parallel' };
return await parallel([() => agent('good'), () => agent('bad'), () => { throw new Error('x'); }, () => agent('fine')]);`);
    expect(view.result).toEqual(['good', null, null, 'fine']);
    expect(view.helpers.find((helper) => helper.state === 'failed')?.error).toBe('boom');
  });

  it('pipeline() moves each item on without waiting for the others, and a throwing stage gives null', async () => {
    const slow = deferred<HelperResult>();
    startHelper.mockImplementation(async (request: HelperRequest) => request.prompt === 'draft b' ? slow.promise : done(request.prompt));
    const started = await startWorkflowRun({ conversationId: 'chat', script: `export const meta = { name: 'Pipe' };
return await pipeline(['a', 'b', 'c'],
  (item) => agent('draft ' + item),
  (previous, item, index) => { if (item === 'c') throw new Error('no'); return agent('check ' + previous + ' ' + index); });` });
    if (!started.ok) throw new Error(started.error);
    // Item a reaches its second stage while item b's first stage still works.
    await until(() => promptsAsked().includes('check draft a 0'));
    expect(promptsAsked()).not.toContain('check draft b 1');
    slow.resolve(done('draft b'));
    await waitForWorkflowRun(started.run.runId);
    expect((await getWorkflowRun(started.run.runId))!.result).toEqual(['check draft a 0', 'check draft b 1', null]);
  });

  it('passes schema and the other options to the helper and returns its JSON', async () => {
    startHelper.mockImplementation(async () => done('{"ok":true}', { json: { ok: true } }));
    const view = await run(`export const meta = { name: 'Schema' };
return await agent('judge', { schema: { type: 'object' }, model: 'Local', effort: 'high', apps: ['files', { server: 'github', tools: ['search'] }], flow: 'Reviewer', checklist: ['a', ''] });`);
    expect(view.result).toEqual({ ok: true });
    expect(startHelper.mock.calls[0][0]).toMatchObject({
      outputSchema: { type: 'object' }, model: 'Local', effort: 'high', flow: 'Reviewer', checklist: ['a'],
      apps: [{ server: 'files' }, { server: 'github', tools: ['search'] }],
    });
  });

  it('switches off Date.now(), Math.random() and new Date() so a replay is exact', async () => {
    for (const [code, what] of [['Date.now()', 'Date.now()'], ['Math.random()', 'Math.random()'], ['new Date()', 'new Date()']]) {
      const view = await run(`export const meta = { name: 'Clock' };\nreturn ${code};`);
      expect(view.status).toBe('failed');
      expect(view.error).toContain(what);
    }
    const fixed = await run(`export const meta = { name: 'Fixed' };\nreturn new Date(0).toISOString();`);
    expect(fixed.result).toBe('1970-01-01T00:00:00.000Z');
  });

  it('refuses a script with import before anything runs', async () => {
    expect(await startWorkflowRun({ conversationId: 'chat', script: "export const meta = { name: 'x' };\nawait import('fs');" }))
      .toMatchObject({ ok: false, error: expect.stringContaining('import()') });
    expect(startHelper).not.toHaveBeenCalled();
  });
});

describe('the run log and resume', () => {
  const script = (second = 'second') => `export const meta = { name: 'Three' };
const a = await agent('first');
const b = await agent('${second}');
const c = await agent('third');
return [a, b, c];`;

  it('after Stop, continuing replays the finished helpers and runs the rest', async () => {
    const hanging = deferred<HelperResult>();
    startHelper.mockImplementation(async (request: HelperRequest) => {
      if (request.prompt === 'second' && startHelper.mock.calls.length === 2) {
        request.signal?.addEventListener('abort', () => hanging.resolve({ status: 'cancelled', childConversationId: 'c2' }));
        return hanging.promise;
      }
      return done(request.prompt);
    });
    const started = await startWorkflowRun({ conversationId: 'chat', script: script() });
    if (!started.ok) throw new Error(started.error);
    await until(() => startHelper.mock.calls.length === 2);
    const stopped = await stopWorkflowRun(started.run.runId, 'chat');
    expect(stopped).toMatchObject({ ok: true, run: { status: 'stopped' } });
    expect(deliver).not.toHaveBeenCalled();

    expect(await continueWorkflowRun(started.run.runId, { conversationId: 'chat' })).toMatchObject({ ok: true });
    await waitForWorkflowRun(started.run.runId);
    const view = (await getWorkflowRun(started.run.runId))!;
    expect(view.status).toBe('completed');
    expect(view.result).toEqual(['first', 'second', 'third']);
    // "first" ran once; "second" ran again after the stop; "third" ran once.
    expect(promptsAsked()).toEqual(['first', 'second', 'second', 'third']);
    expect(view.helpers.map((helper) => helper.state)).toEqual(['completed', 'completed', 'completed']);
    // The card reads the run again, so it must still say which answer came from the log.
    expect(view.helpers.map((helper) => Boolean(helper.replayed))).toEqual([true, false, false]);
  });

  it('goes on when it is continued right after Stop, and only once when it is asked twice', async () => {
    const ending = deferred<void>();
    (patchTask as jest.Mock).mockImplementationOnce(async () => { await ending.promise; return null; });
    startHelper.mockImplementation(async (request: HelperRequest) => {
      if (startHelper.mock.calls.length > 1) return done(request.prompt);
      await new Promise(resolve => request.signal?.addEventListener('abort', resolve));
      return { status: 'cancelled', childConversationId: 'c1' };
    });
    const started = await startWorkflowRun({ conversationId: 'chat', script: script() });
    if (!started.ok) throw new Error(started.error);
    const { runId } = started.run;
    await until(() => startHelper.mock.calls.length === 1);
    const stopping = stopWorkflowRun(runId, 'chat');
    await until(async () => (await getWorkflowRun(runId))?.status === 'stopped');
    const continued = [continueWorkflowRun(runId, { conversationId: 'chat' }), continueWorkflowRun(runId, { conversationId: 'chat' })];
    ending.resolve();
    await stopping;
    expect(await Promise.all(continued)).toMatchObject([{ ok: true }, { ok: true }]);
    await waitForWorkflowRun(runId);
    expect(await getWorkflowRun(runId)).toMatchObject({ status: 'completed', result: ['first', 'second', 'third'] });
    expect(promptsAsked()).toEqual(['first', 'first', 'second', 'third']);
  });

  it('goes on after Undo of a deleted chat, also when its helper stopped later than the workflow', async () => {
    const ending = deferred<HelperResult>();
    startHelper.mockImplementation(async (request: HelperRequest) => (startHelper.mock.calls.length === 1 ? ending.promise : done(request.prompt)));
    const started = await startWorkflowRun({ conversationId: 'chat', script: script() });
    if (!started.ok) throw new Error(started.error);
    const { runId } = started.run;
    await until(() => startHelper.mock.calls.length === 1);
    await holdWorkflowsOfDeletedChats(new Set(['chat']));
    expect(await getWorkflowRun(runId)).toMatchObject({ status: 'stopped' });
    const saved = mockSaveCollectionItem.mock.calls.length;
    events.length = 0;
    ending.resolve({ status: 'cancelled', childConversationId: 'c1' });
    await ending.promise;
    await nextTurn();
    expect(mockSaveCollectionItem.mock.calls).toHaveLength(saved);
    expect(events).toEqual([]);

    await resumeWorkflowsOfRestoredChats(new Set(['chat']));
    await waitForWorkflowRun(runId);
    expect(await getWorkflowRun(runId)).toMatchObject({ status: 'completed', result: ['first', 'second', 'third'] });
  });

  it('Stop does not wait for a full disk', async () => {
    const hanging = deferred<HelperResult>();
    startHelper.mockImplementation(async (request: HelperRequest) => {
      request.signal?.addEventListener('abort', () => hanging.resolve({ status: 'cancelled', childConversationId: 'c1' }));
      return hanging.promise;
    });
    const started = await startWorkflowRun({ conversationId: 'chat', script: script() });
    if (!started.ok) throw new Error(started.error);
    await until(() => startHelper.mock.calls.length === 1);
    workflowSaveFailure = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    expect(await stopWorkflowRun(started.run.runId, 'chat')).toMatchObject({ ok: true, run: { status: 'stopped' } });
    workflowSaveFailure = undefined;
    await until(async () => (await loadCollectionItem<{ status?: string }>('conversation-workflows', started.run.runId, {})).status === 'stopped');
  });

  it('reruns the first changed call and every call after it', async () => {
    startHelper.mockImplementation(async (request: HelperRequest) => done(request.prompt));
    const first = await run(script());
    const record = (await loadWorkflowRun(first.runId))!;
    record.script = script('second, changed');
    record.status = 'stopped';
    await saveWorkflowRun(record);
    startHelper.mockClear();
    await continueWorkflowRun(first.runId);
    await waitForWorkflowRun(first.runId);
    expect(promptsAsked()).toEqual(['second, changed', 'third']);
    expect((await getWorkflowRun(first.runId))!.result).toEqual(['first', 'second, changed', 'third']);
  });

  it('continues by itself a run that another process owned when FLUJO stopped', async () => {
    startHelper.mockImplementation(async (request: HelperRequest) => done(request.prompt));
    const finished = await run(script());
    const record = (await loadWorkflowRun(finished.runId))!;
    // As if FLUJO stopped while "third" was still running.
    record.status = 'running';
    record.ownerId = 'owner-before-restart';
    record.calls[2].state = 'running';
    await saveWorkflowRun(record);
    startHelper.mockClear();
    expect(await resumeInterruptedWorkflowRuns()).toEqual({ resumed: 1 });
    await waitForWorkflowRun(finished.runId);
    expect(promptsAsked()).toEqual(['third']);
    expect((await getWorkflowRun(finished.runId))!.status).toBe('completed');
    expect(await resumeInterruptedWorkflowRuns()).toEqual({ resumed: 0 });
  });

  it('works for whoever started it, also after a restart and when somebody else lets it go on', async () => {
    const workedFor: unknown[] = [];
    startHelper.mockImplementation(async (request: HelperRequest) => {
      workedFor.push([request.prompt, currentStarter(), linkedMachineMark()]);
      return done(request.prompt);
    });
    const { runId } = await runForAutomationStarter('ann', () => runForLinkedMachine('laptop', () => run(script())));
    const asked = async (goOn: () => Promise<unknown>) => {
      const record = (await loadWorkflowRun(runId))!;
      Object.assign(record, { status: 'running', ownerId: 'owner-before-restart' });
      record.calls[2].state = 'running';
      await saveWorkflowRun(record);
      workedFor.length = 0;
      await goOn();
      await waitForWorkflowRun(runId);
      return workedFor;
    };
    expect(await asked(resumeInterruptedWorkflowRuns)).toEqual([['third', 'ann', 'laptop']]);
    expect(await asked(() => runForAutomationStarter('bob', () => continueWorkflowRun(runId)))).toEqual([['third', 'ann', 'laptop']]);
  });

  it('replays completed later phases when an earlier helper failed again, and reruns downstream calls when a failed or cancelled helper succeeds', async () => {
    const parallelScript = `export const meta = { name: 'Resilient' };
const [good, bad] = await parallel([() => agent('good'), () => agent('bad')]);
if (bad) await agent('same-step');
const after = await agent('same-step');
const last = await agent('last');
return { good, bad, after, last };`;

    let badSucceeds = false;
    startHelper.mockImplementation(async (request: HelperRequest) => {
      if (request.prompt === 'bad' && !badSucceeds) {
        return { status: 'failed', error: 'missing model', childConversationId: 'c-bad' };
      }
      return done(`${request.prompt}-${startHelper.mock.calls.length}`);
    });
    const finished = await run(parallelScript);
    const record = (await loadWorkflowRun(finished.runId))!;
    // Interrupted during 'last' while 'bad' had failed and 'same-step' had completed.
    record.status = 'running';
    record.ownerId = 'owner-before-restart';
    record.calls.find(c => c.key.startsWith(record.calls[3]!.key.split('#')[0]!))!.state = 'running';
    await saveWorkflowRun(record);

    startHelper.mockClear();
    expect(await resumeInterruptedWorkflowRuns()).toEqual({ resumed: 1 });
    await waitForWorkflowRun(finished.runId);
    // 'bad' failed again -> completed 'same-step' replayed without running again; only 'bad' and 'last' ran.
    expect(promptsAsked()).toEqual(['bad', 'last']);

    // Now simulate 'bad' having been cancelled individually (without stoppedByPerson) in Run 1, and succeeding on resume:
    const cancelledRecord = (await loadWorkflowRun(finished.runId))!;
    cancelledRecord.status = 'stopped';
    const badCall = cancelledRecord.calls.find(c => c.value === null)!;
    badCall.state = 'cancelled';
    badCall.stoppedByPerson = undefined;
    await saveWorkflowRun(cancelledRecord);

    badSucceeds = true;
    startHelper.mockClear();
    await continueWorkflowRun(finished.runId);
    await waitForWorkflowRun(finished.runId);
    // Because 'bad' now completed instead of returning null, downstream 'same-step' calls must NOT replay Run 1's null-branch answer.
    expect(promptsAsked()).toEqual(['bad', 'same-step', 'same-step', 'last']);
  });
});

describe('an app a script calls', () => {
  const name = 'mail__send_it';
  const script = `export const meta = { name: 'Mail' };\nreturn await tools.mail.send_it({ to: 'ada' });`;
  const asked = () => listPendingToolCalls('chat');
  /** The workflow waited for the person when FLUJO stopped. */
  const interrupted = async () => {
    const toolNameMap = { [name]: { server: 'mail', tool: 'send_it', clientGeneration: mockApp.generation, schemaHash: hashSchema(mockApp.schema) } };
    Object.assign(getConversationStates().get('chat')!, { requireApproval: true, toolNameMap });
    const started = await startWorkflowRun({
      conversationId: 'chat', script, stepTools: { toolNameMap, offeredToolNames: [name] }, approve: createLiveToolApproval({ conversationId: 'chat', level: 'ask', toolNameMap }),
    });
    if (!started.ok) throw new Error(started.error);
    const { runId } = started.run;
    await until(() => asked().length === 1);
    const [{ id }] = asked();
    const record = structuredClone((await loadWorkflowRun(runId))!);
    await stopWorkflowRun(runId);
    await saveWorkflowRun({ ...record, status: 'running', ownerId: 'owner-before-restart' });
    mockApp.generation += 1;
    return { runId, id };
  };
  beforeEach(() => { mockApp.callTool.mockClear(); mockApp.schema = { type: 'object' }; });

  it('is asked for under the same name after a restart, and runs once the person said yes', async () => {
    const { runId, id } = await interrupted();
    expect(await resumeInterruptedWorkflowRuns()).toEqual({ resumed: 1 });
    await until(() => asked().length === 1);
    expect(asked()[0]).toMatchObject({ id, asks: { app: 'mail', tool: 'send_it' } });
    expect(mockApp.callTool).not.toHaveBeenCalled();
    resolvePendingApproval('chat', id, { approved: true });
    await waitForWorkflowRun(runId);
    expect((await getWorkflowRun(runId))!.result).toBe('sent');
    expect(mockApp.callTool).toHaveBeenCalledTimes(1);
  });

  it('is not called when its tool became another one while FLUJO was closed', async () => {
    const { runId, id } = await interrupted();
    mockApp.schema = { type: 'object', required: ['everything'] } as never;
    await resumeInterruptedWorkflowRuns();
    await until(() => asked().length === 1);
    resolvePendingApproval('chat', id, { approved: true });
    await waitForWorkflowRun(runId);
    expect((await getWorkflowRun(runId))!.status).toBe('failed');
    expect(mockApp.callTool).not.toHaveBeenCalled();
  });
});

describe('limits that heal', () => {
  it('does not restart a helper after its own progress guard found a real circle', async () => {
    startHelper.mockResolvedValue({ status: 'failed', failureReason: 'stalled', error: 'repeated tool circle', childConversationId: 'c' });
    const view = await run(`export const meta = { name: 'Stall' };\nreturn await agent('stuck');`);
    expect(startHelper).toHaveBeenCalledTimes(1);
    expect(view.result).toBeNull();
    expect(view.status).toBe('completed');
  });

  it('pauses the run at a usage limit and goes on after the reset', async () => {
    startHelper
      .mockResolvedValueOnce({ status: 'failed', error: 'Usage limit reached. Try again in 1 second.', childConversationId: 'c1' })
      .mockResolvedValueOnce(done('after the reset'));
    const view = await run(`export const meta = { name: 'Limit' };\nreturn await agent('work');`);
    expect(view.result).toBe('after the reset');
    expect(events.filter((event) => event.change === 'status').map((event) => event.status)).toEqual(expect.arrayContaining(['paused', 'running']));
  });

  it('says when it goes on: at the reset of a usage limit, and not by itself when a person paused it', async () => {
    startHelper.mockResolvedValueOnce({ status: 'failed', error: 'Usage limit reached. Try again in 3 hours.', childConversationId: 'c1' });
    const started = await startWorkflowRun({ conversationId: 'chat', script: `export const meta = { name: 'Limit' };\nreturn await agent('work');` });
    if (!started.ok) throw new Error(started.error);
    const { runId } = started.run;
    await until(() => workflowsGoOnAt().length === 1);
    expect(workflowsGoOnAt()).toEqual([(await getWorkflowRun(runId))!.pausedUntil]);
    startHelper.mockReturnValue(new Promise(() => undefined));
    await continueWorkflowRun(runId);
    await pauseWorkflowRun(runId, 'chat');
    expect(workflowsGoOnAt()).toEqual([]);
    await stopWorkflowRun(runId, 'chat');
  });

  it('is at work while its script uses an app, and not while a person is asked for that', async () => {
    const answer = deferred<{ approved: boolean }>();
    const reply = deferred<unknown>();
    const callTool = jest.fn(() => reply.promise);
    Object.assign(mcpService, { callTool });
    const approve = jest.fn(() => answer.promise);
    const started = await startWorkflowRun({
      conversationId: 'chat', script: `export const meta = { name: 'App' };\nreturn await tools.shell.run({});`,
      stepTools: { toolNameMap: { mcp_run: { server: 'shell', tool: 'run' } } }, approve,
    });
    if (!started.ok) throw new Error(started.error);
    await until(() => approve.mock.calls.length === 1);
    expect(workflowsGoOnAt(1)).toEqual([]);
    answer.resolve({ approved: true });
    await until(() => callTool.mock.calls.length === 1);
    expect(workflowsGoOnAt(1)).toEqual([1]);
    reply.resolve({ success: true, data: { content: [{ type: 'text', text: 'tests passed' }] } });
    await waitForWorkflowRun(started.run.runId);
    expect((await getWorkflowRun(started.run.runId))!.status).toBe('completed');
    expect(workflowsGoOnAt(1)).toEqual([]);
  });

  it('reads when a usage limit resets', () => {
    expect(usageLimitResetAt('Try again in 20 minutes.', 0)).toBe(1_200_000);
    expect(usageLimitResetAt('resets in 3 hours', 0)).toBe(10_800_000);
    expect(usageLimitResetAt('Limit resets at 2030-01-01T00:00:00Z', 0)).toBe(Date.parse('2030-01-01T00:00:00Z'));
    expect(usageLimitResetAt('limit reached', 0)).toBeUndefined();
  });

  it('shows a helper waiting for a free place', async () => {
    startHelper.mockImplementation(async (request: HelperRequest, hooks?: { onProgress?: (event: unknown) => void }) => {
      hooks?.onProgress?.({ childConversationId: 'c', state: 'waiting' });
      hooks?.onProgress?.({ childConversationId: 'c', state: 'running' });
      return done(request.prompt);
    });
    await run(`export const meta = { name: 'Wait' };\nreturn await agent('later');`);
    expect(events.filter((event) => event.change === 'helper').map((event) => (event.helper as { state: string }).state))
      .toEqual(expect.arrayContaining(['waiting', 'running', 'completed']));
  });

  it('keeps starting helpers beyond the old go-ahead count', async () => {
    startHelper.mockImplementation(async (request: HelperRequest) => done(request.prompt));
    const finished = await run(`export const meta = { name: 'Many' };\nreturn await agent('one more ' + args.n);`, { n: 1 });
    const record = (await loadWorkflowRun(finished.runId))!;
    record.args = { n: 2 };
    record.status = 'stopped';
    record.helpersStarted = 1_000;
    await saveWorkflowRun(record);
    startHelper.mockClear();
    await continueWorkflowRun(finished.runId);
    await waitUntil(async () => (await getWorkflowRun(finished.runId))!.status !== 'running');
    await waitForWorkflowRun(finished.runId);
    expect(promptsAsked()).toEqual(['one more 2']);
    expect((await getWorkflowRun(finished.runId))!.helperCount).toBe(1_001);
  });

  it('accepts workflow arguments beyond the old one-megabyte refusal', async () => {
    const text = 'x'.repeat(1_000_001);
    const view = await run(`export const meta = { name: 'Large input' };\nreturn args.text.length;`, { text });
    expect(view).toMatchObject({ status: 'completed', result: text.length });
  });

  /** Continues a run that asks for six helpers at once, with this many already started. */
  async function continueWithSixHelpers(helpersStarted: number, status: 'stopped' | 'paused' = 'stopped'): Promise<string> {
    const finished = await run(`export const meta = { name: 'Together' };
const answers = parallel(args.names.map((name) => () => agent(name)));
log('asked');
return await answers;`, { names: [] });
    const record = (await loadWorkflowRun(finished.runId))!;
    Object.assign(record, { args: { names: ['a', 'b', 'c', 'd', 'e', 'f'] }, status, helpersStarted, logs: [] });
    await saveWorkflowRun(record);
    await continueWorkflowRun(finished.runId);
    await waitUntil(async () => (await getWorkflowRun(finished.runId))!.logs.length > 0);
    return finished.runId;
  }
  const statusOf = async (runId: string) => (await getWorkflowRun(runId))!.status;

  it('starts helpers past the old count of 1,000 all together after a pause, and counts each once', async () => {
    startHelper.mockImplementation(async (request: HelperRequest) => done(request.prompt));
    const runId = await continueWithSixHelpers(998, 'paused');
    expect(startHelper).not.toHaveBeenCalled();
    await continueWorkflowRun(runId);
    await waitForWorkflowRun(runId);
    expect(await getWorkflowRun(runId)).toMatchObject({ status: 'completed', result: ['a', 'b', 'c', 'd', 'e', 'f'], helperCount: 1_004 });
  });

  it('goes on by itself with a run an earlier version left waiting for a go-ahead', async () => {
    startHelper.mockImplementation(async (request: HelperRequest) => done(request.prompt));
    const finished = await run(`export const meta = { name: 'Three' };
return [await agent('first'), await agent('second'), await agent('third')];`);
    const record = (await loadWorkflowRun(finished.runId))!;
    Object.assign(record, { status: 'waiting_for_go_ahead', ownerId: 'owner-before-restart' });
    record.calls[2].state = 'running';
    await saveWorkflowRun(record);
    startHelper.mockClear();
    expect(await resumeInterruptedWorkflowRuns()).toEqual({ resumed: 1 });
    await waitForWorkflowRun(finished.runId);
    expect(promptsAsked()).toEqual(['third']);
    expect((await getWorkflowRun(finished.runId))!.status).toBe('completed');
  });

  it('has as many helpers under way as the script asks for, not as many as the computer has processors', async () => {
    const finish = deferred<void>();
    startHelper.mockImplementation(async (request: HelperRequest) => { await finish.promise; return done(request.prompt); });
    const many = 4 * os.availableParallelism() + 16;
    const started = await startWorkflowRun({ conversationId: 'chat', args: { many }, script: `export const meta = { name: 'Wide' };
return (await parallel(Array.from({ length: args.many }, (_, index) => () => agent('job ' + index)))).length;` });
    if (!started.ok) throw new Error(started.error);
    await until(() => startHelper.mock.calls.length === many);
    finish.resolve();
    await waitForWorkflowRun(started.run.runId);
    expect((await getWorkflowRun(started.run.runId))!.result).toBe(many);
  });

  /** Helpers run as real background children; `finish` ends the ones that started. */
  function helpersAsBackgroundChildren(preparation?: Promise<void>): Map<string, () => void> {
    const finish = new Map<string, () => void>();
    startHelper.mockImplementation(async (request: HelperRequest): Promise<HelperResult> => {
      await preparation;
      const controller = new AbortController();
      request.signal?.addEventListener('abort', () => controller.abort(), { once: true });
      if (request.signal?.aborted) controller.abort();
      const task = await createTask({ status: 'working', originConversationId: 'chat', flowId: 'helper', childConversationId: request.prompt, input: { prompt: request.prompt } });
      const ended = await runBackgroundChildJob({
        task: task!, owner: 'chat', controller, stallMs: 600_000, deliverToParent: false, heldBack: request.heldBack,
        run: () => new Promise((resolve) => finish.set(request.prompt, () => resolve({ status: 'completed', outputText: request.prompt }))),
      });
      return { status: ended.status as HelperResult['status'], text: ended.outputText, childConversationId: request.prompt };
    });
    return finish;
  }

  it('ends a helper that is stopped while a paused workflow still prepares it', async () => {
    const preparation = deferred<void>();
    const finish = helpersAsBackgroundChildren(preparation.promise);
    const started = await startWorkflowRun({ conversationId: 'chat', script: `export const meta = { name: 'Prepare' };
return await agent('one');` });
    if (!started.ok) throw new Error(started.error);
    const { runId } = started.run;
    await until(() => startHelper.mock.calls.length === 1);
    await pauseWorkflowRun(runId, 'chat');
    expect(stopWorkflowHelper(runId, 0, 'chat')).toBe(true);
    preparation.resolve();
    await waitUntil(async () => (await getWorkflowRun(runId))!.helpers[0].state === 'cancelled');
    await waitForWorkflowRun(runId);
    expect(finish.size).toBe(0);
  });

  it('starts no helper during a pause, not even one that already waits for a free place', async () => {
    setAgentCapacitySettings({ maxHelpers: 1 });
    const finish = helpersAsBackgroundChildren();
    try {
      const started = await startWorkflowRun({ conversationId: 'chat', script: `export const meta = { name: 'Pause' };
return await parallel(['one', 'two', 'three'].map((name) => () => agent(name)));` });
      if (!started.ok) throw new Error(started.error);
      const { runId } = started.run;
      const helperStates = async () => (await getWorkflowRun(runId))!.helpers.map((helper) => helper.state);
      await until(() => finish.has('one') && backgroundPlaceDiagnostics().waiting === 2);
      await pauseWorkflowRun(runId, 'chat');
      finish.get('one')!();
      await waitUntil(async () => (await helperStates())[0] === 'completed');
      await until(() => backgroundPlaceDiagnostics().waiting === 0);
      expect(backgroundPlaceDiagnostics().running).toBe(0);
      expect([...finish.keys()]).toEqual(['one']);

      expect(stopWorkflowHelper(runId, 1, 'chat')).toBe(true);
      await waitUntil(async () => (await helperStates())[1] === 'cancelled');
      expect((await helperStates())[2]).toBe('waiting');

      await continueWorkflowRun(runId);
      await until(() => finish.has('three'));
      finish.get('three')!();
      await waitForWorkflowRun(runId);
      expect((await getWorkflowRun(runId))!.result).toEqual(['one', null, 'three']);
    } finally {
      setAgentCapacitySettings({});
    }
  });
});
