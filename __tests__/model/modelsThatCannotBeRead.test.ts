/** The file of the AIs can be busy for a moment. That never means that there are none. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { GET as listModels } from '@/app/api/model/route';
import { DELETE as deleteModel, GET as getModel, PATCH as changeModel } from '@/app/api/model/[id]/route';
import { setupOfChat } from '@/backend/execution/flow/chatSetup/setupOfChat';
import type { SharedState } from '@/backend/execution/flow/types';
import { modelService } from '@/backend/services/model';
import { AisNotReadableError } from '@/backend/services/model/storedModels';
import type { Model } from '@/shared/types/model';
import { quickChatFlowId, synthesizeQuickChatFlow } from '@/utils/shared/quickChat';
import { getCurrentWorkspace, getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';

let sequence = 0;
const isolated = (task: () => Promise<void>) => runWithWorkspace(`models-not-readable-${process.pid}-${++sequence}`, task);
const fileOfAis = () => path.join(getWorkspaceDataDir(), 'db', 'models.json');

const model: Model = { id: 'writer-ai', name: 'vendor/writer', displayName: 'Writer', ApiKey: 'key', provider: 'openai', adapter: 'openai', baseUrl: 'https://ai.invalid/v1' };

function keepBusy() {
  const file = fileOfAis();
  const { readFile } = fs;
  jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
    if (args[0] === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return readFile(...args);
  }) as typeof readFile);
}

const request = (method = 'GET', body?: unknown) => new Request('http://localhost/api/model/writer-ai', {
  method, headers: { 'x-flujo-workspace': getCurrentWorkspace(), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
}) as never;
const context = { params: Promise.resolve({ id: 'writer-ai' }) };

afterEach(() => jest.restoreAllMocks());

it('is told as not readable by everything that asks for them, and they are there again afterwards', () => isolated(async () => {
  expect(await modelService.addModel(model)).toMatchObject({ success: true });
  keepBusy();

  await expect(modelService.loadModels()).rejects.toThrow(AisNotReadableError);
  await expect(modelService.getModel('writer-ai')).rejects.toThrow(AisNotReadableError);
  for (const answer of [
    await listModels(request()), await getModel(request(), context), await changeModel(request('PATCH', { displayName: 'New' }), context),
    await deleteModel(request('DELETE'), context),
  ]) {
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({ code: 'ais-not-readable' });
  }
  expect(await modelService.generateChatCompletion({ modelIdentifier: 'Writer', messages: [{ role: 'user', content: 'Hello' }] } as never))
    .toMatchObject({ success: false, statusCode: 503, error: { code: 'models_not_readable' } });

  jest.restoreAllMocks();
  expect((await modelService.loadModels()).map(({ id }) => id)).toEqual(['writer-ai']);
}));

it('does not call the AI of a chat deleted', () => isolated(async () => {
  expect(await modelService.addModel(model)).toMatchObject({ success: true });
  const { flow } = synthesizeQuickChatFlow({ conversationId: 'chat', modelId: model.id } as never, { models: [model], servers: [] });
  const chat = { flowId: quickChatFlowId('chat'), flowSnapshot: flow } as unknown as SharedState;
  keepBusy();
  const setup = await setupOfChat('chat', chat);
  expect(setup).toMatchObject({ answerer: { kind: 'ai', id: 'writer-ai' } });
  expect(setup.missing).toBeUndefined();
}));

it('still opens FLUJO when the file is damaged for good', () => isolated(async () => {
  expect(await modelService.addModel(model)).toMatchObject({ success: true });
  await fs.writeFile(fileOfAis(), '[{"id": "wri');
  expect(await modelService.loadModels()).toEqual([]);
}));
