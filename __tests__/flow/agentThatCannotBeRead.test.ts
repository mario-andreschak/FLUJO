/** An agent whose file is busy or damaged is still there. Only a missing file means that it was deleted. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { GET as getAgent } from '@/app/api/flow/[id]/route';
import { setupOfChat } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { runFlow } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import { flowService } from '@/backend/services/flow';
import { AgentNotReadableError } from '@/backend/services/flow/agentNotReadable';
import { missingTargets } from '@/backend/services/scheduler/missingTargets';
import type { Flow } from '@/shared/types/flow';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { getCurrentWorkspace, getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';

jest.setTimeout(120_000);

let sequence = 0;
const isolated = (task: () => Promise<void>) =>
  runWithWorkspace(`agent-not-readable-${process.pid}-${++sequence}`, task);

const fileOf = (id: string) => path.join(getWorkspaceDataDir(), 'db', 'flows', `${id}.json`);

async function saveAgents(...ids: string[]) {
  for (const id of ids) {
    const flow = { ...compileFlowSpec({
      name: id, nodes: [{ key: 'start', type: 'start' }, { key: 'work', type: 'process' }], edges: [{ from: 'start', to: 'work' }],
    }).flow, id } as Flow;
    expect(await flowService.saveFlow(flow)).toEqual({ success: true });
  }
}

function keepBusy(id: string) {
  const file = fileOf(id);
  const { readFile } = fs;
  return jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
    if (args[0] === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return readFile(...args);
  }) as typeof readFile);
}

const troubles = {
  busy: async (id: string) => { keepBusy(id); },
  damaged: (id: string) => fs.writeFile(fileOf(id), '{"id": "wri'),
  empty: (id: string) => fs.writeFile(fileOf(id), ''),
  'not an agent any more': (id: string) => fs.writeFile(fileOf(id), '{"nodes": 7}'),
};

const daily = (flowId: string) => ({ id: 'daily', name: 'Daily digest', flowId, trigger: { type: 'schedule' } }) as unknown as PlannedExecution;
const chatWith = (flowId: string) => ({ flowId }) as SharedState;

afterEach(() => jest.restoreAllMocks());

describe.each(Object.entries(troubles))('an agent whose file is %s', (_name, trouble) => {
  it('is told as not readable, and never as deleted', () => isolated(async () => {
    await saveAgents('writer', 'other');
    (global as { __flujo_flowsCacheByWorkspace?: Map<string, unknown> }).__flujo_flowsCacheByWorkspace?.clear();
    await trouble('writer');

    await expect(flowService.getFlow('writer')).rejects.toThrow(AgentNotReadableError);
    await expect(flowService.readFlowExecutionSnapshot('writer')).rejects.toThrow(AgentNotReadableError);
    expect((await flowService.loadFlows()).map(({ id }) => id)).toEqual(['other']);

    expect(await missingTargets([daily('writer')])).toEqual(new Map());
    expect((await setupOfChat('chat', chatWith('writer'))).missing).toBeUndefined();

    const answer = await getAgent(new Request('http://localhost/api/flow/writer', { headers: { 'x-flujo-workspace': getCurrentWorkspace() } }) as never, { params: Promise.resolve({ id: 'writer' }) });
    expect(answer.status).toBe(503);

    const run = await runFlow({ source: 'chat', flowId: 'writer', messages: [{ role: 'user', content: 'Hello' }], flujo: false, ephemeral: true } as never);
    expect(run).toMatchObject({ status: 'error', error: { message: expect.stringContaining('was not deleted') } });
    expect(run).not.toHaveProperty('flowNotFound');
  }));
});

it('takes an agent for deleted when there is no file', () => isolated(async () => {
  await saveAgents('writer');
  await flowService.moveToTrash('writer');

  expect(await flowService.getFlow('writer')).toBeNull();
  expect(await flowService.readFlowExecutionSnapshot('writer')).toBeNull();
  expect(await flowService.getFlow('../writer')).toBeNull();
  expect(await missingTargets([daily('writer')])).toEqual(new Map([['daily', expect.objectContaining({ kind: 'agent', name: 'writer', trashId: expect.any(String) })]]));
  expect((await setupOfChat('chat', chatWith('writer'))).missing).toMatchObject({ kind: 'agent', name: 'writer' });
}));

it('has every agent in the list again as soon as the file is free', () => isolated(async () => {
  await saveAgents('writer', 'other');
  (global as { __flujo_flowsCacheByWorkspace?: Map<string, unknown> }).__flujo_flowsCacheByWorkspace?.clear();
  const busy = keepBusy('writer');
  expect((await flowService.loadFlows()).map(({ id }) => id)).toEqual(['other']);
  busy.mockRestore();
  expect((await flowService.loadFlows()).map(({ id }) => id).sort()).toEqual(['other', 'writer']);
}));

it('deletes an agent that is open here although its file is damaged', () => isolated(async () => {
  await saveAgents('writer');
  await flowService.loadFlows();
  await troubles.damaged('writer');
  expect(await flowService.moveToTrash('writer')).toMatchObject({ flow: { name: 'writer' } });
  expect(await flowService.getFlow('writer')).toBeNull();
}));
