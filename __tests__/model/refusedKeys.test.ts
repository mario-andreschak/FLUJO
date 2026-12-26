import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promises as fs } from 'node:fs';
import { NextRequest } from 'next/server';
import { GET as listAis } from '@/app/api/model/route';
import { POST as askAboutKey } from '@/app/api/model/key/route';
import { createProviderAttemptRecorder } from '@/backend/execution/flow/handlers/providerAttemptStatistics';
import { modelService } from '@/backend/services/model';
import { credentialFingerprint } from '@/backend/services/statistics';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { getWorkspaceDir } from '@/utils/workspace';
import { useTemporaryDataDir } from '../accounts/helpers';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null, isLocked: async () => false }));

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
let service: Server;
let baseUrl: string;
/** Set for a service that lists its AIs to everybody. */
let isOpenToAll = false;

beforeEach(async () => {
  isOpenToAll = false;
  data = await useTemporaryDataDir();
  await fs.mkdir(getWorkspaceDir('default-workspace'), { recursive: true });
  service = createServer((request, answer) => {
    answer.statusCode = isOpenToAll || request.headers.authorization === 'Bearer right' ? 200 : 401;
    answer.end(JSON.stringify({ data: [{ id: 'some-ai' }] }));
  });
  await new Promise<void>(done => { service.listen(0, '127.0.0.1', done); });
  baseUrl = `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`;
});
afterEach(async () => {
  await new Promise(done => { service.close(done); });
  await data.restore();
});

const add = (ApiKey: string) => modelService.addModel({ id: 'mine', name: 'some-ai', ApiKey, provider: 'openai', adapter: 'openai', baseUrl });
const check = async () => (await (await askAboutKey(new NextRequest('http://localhost:4200/api/model/key', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId: 'mine' }),
}))).json() as { answer: string }).answer;
const listed = async () => (await (await listAis()).json() as Model[])[0];

it('says after saving whether the service accepts the key, and keeps a refused one', async () => {
  await add('wrong');
  expect(await check()).toBe('refused');
  expect(await listed()).toMatchObject({ keyRefused: true });
  expect((await modelService.getModel('mine'))?.ApiKey).not.toBe('');

  await modelService.changeModel('mine', { ApiKey: 'right' });
  expect(await listed()).not.toHaveProperty('keyRefused');
  expect(await check()).toBe('works');
});

it('does not say that a key works where everybody gets the same answer, or where nobody answers', async () => {
  await add('wrong');
  isOpenToAll = true;
  expect(await check()).toBe('unknown');
  await modelService.changeModel('mine', { baseUrl: 'http://127.0.0.1:1/v1', ApiKey: 'wrong' });
  expect(await check()).toBe('unknown');
  expect(await listed()).not.toHaveProperty('keyRefused');
});

it('remembers a refusal from a run until a run gets an answer', async () => {
  await add('wrong');
  const [model] = await modelService.loadModels();
  const credentialId = await credentialFingerprint('wrong');
  const attempt = createProviderAttemptRecorder({ invocationId: 'run', routing: () => ({ model, credentialId }) });

  attempt({ outcome: 'error', durationMs: 1, error: { code: 401 } });
  await waitUntil(async () => (await listed()).keyRefused === true);

  attempt({ outcome: 'error', durationMs: 1, error: { code: 'rate_limit' } });
  expect(await listed()).toMatchObject({ keyRefused: true });

  attempt({ outcome: 'completed', durationMs: 1, result: {} });
  await waitUntil(async () => !(await listed()).keyRefused);
});

it('saves neither the key among the refusals nor the refusal among the AIs', async () => {
  await add('wrong');
  await check();
  expect(JSON.stringify(await loadItem(StorageKey.REFUSED_KEYS, {}))).not.toContain('wrong');
  await modelService.updateModel(await listed());
  expect(JSON.stringify(await loadItem(StorageKey.MODELS, []))).not.toContain('keyRefused');
});

async function waitUntil(isSo: () => Promise<boolean>): Promise<void> {
  while (!await isSo()) await new Promise(next => { setTimeout(next, 10); });
}
