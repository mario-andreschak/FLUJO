/**
 * @jest-environment node
 *
 * A service does not offer a model any more: the AI stands under "Needs you", once, and another model makes everything
 * that uses it work again.
 */
import { promises as fs } from 'node:fs';
import { createProviderAttemptRecorder } from '@/backend/execution/flow/handlers/providerAttemptStatistics';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { fetchCodexModels } from '@/backend/services/model/adapters/codexDiscovery';
import { codexTurnFailure } from '@/backend/services/model/adapters/codexProtocol';
import { lookForGoneModels } from '@/backend/services/model/goneModels';
import { listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import { answerMatter } from '@/backend/services/pendingInputs/openMatters';
import { isModelGone, isNoSuchAi } from '@/shared/noSuchAi';
import { matterOfMissing, type MatterAnswer, type MatterOptions } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { getWorkspaceDir } from '@/utils/workspace';
import { useTemporaryDataDir } from '../accounts/helpers';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/backend/services/model/adapters/codexDiscovery', () => ({ fetchCodexModels: jest.fn() }));
const ask = jest.fn();
jest.mock('@/backend/services/model/adapters/codexAdapter', () => ({
  CodexAdapter: class { createCompletion(input: unknown) { return ask(input); } },
}));

const LISTED = [
  { id: 'gpt-6-astra', name: 'GPT-6 Astra' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', contextWindow: 475_000, reasoningEfforts: ['low', 'medium'] },
  { id: 'gpt-6-terra', name: 'GPT-6 Terra' },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
];
/** What Codex said on January 1, 2027. */
const GONE = Object.assign(new Error(), codexTurnFailure({
  codexErrorInfo: 'modelNotFound', message: "The 'gpt-5.6-terra' model is not supported when using Codex with a ChatGPT account.",
}));
const TERRA = matterOfMissing({ kind: 'ai', id: 'terra' });

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;

beforeEach(async () => {
  data = await useTemporaryDataDir();
  await fs.mkdir(getWorkspaceDir('default-workspace'), { recursive: true });
  jest.mocked(fetchCodexModels).mockReset().mockResolvedValue(LISTED);
  ask.mockReset().mockRejectedValue(GONE);
});
afterEach(() => data.restore());

const codex = (id: string, name: string, more: Partial<Model> = {}) =>
  modelService.addModel({ id, name, displayName: name, ApiKey: '', provider: 'codex', adapter: 'codex-cli', baseUrl: '', ...more } as Model);
const agent = (id: string, name: string, ai: string) => flowService.saveFlow({
  id, name, edges: [], nodes: [{ id: 'work', type: 'process', position: { x: 0, y: 0 }, data: { label: 'Work', type: 'process', properties: { boundModel: ai } } }],
} as unknown as Flow);
const missing = async () => (await listOpenMatters({ personas: true, machines: false })).matters.filter(({ kind }) => kind === 'missing');
const answer = async (given: MatterAnswer) => (await answerMatter(TERRA, given, true) as { input: unknown }).input;
const optionsOf = ({ options }: { options?: unknown }) => options as MatterOptions['missing'];

async function attempt(id: string, outcome: 'completed' | 'error', error?: unknown): Promise<void> {
  const model = (await modelService.getModel(id))!;
  createProviderAttemptRecorder({ runId: undefined, invocationId: 'run', routing: () => ({ model }) })({ outcome, error, durationMs: 1, result: {} });
}

async function terraIsGone(): Promise<void> {
  await codex('terra', 'gpt-5.6-terra', { reasoningEffort: 'high', contextWindow: 200_000 });
  await agent('mail', 'Mail reader', 'terra');
  await agent('news', 'News reader', 'terra');
  await attempt('terra', 'error', GONE);
  await waitUntil(async () => (await missing()).length === 1);
}

it('stands there once with all that uses it, and what is most alike comes first', async () => {
  await terraIsGone();
  await attempt('terra', 'error', GONE);
  const [matter, ...others] = await missing();
  expect(others).toEqual([]);
  expect(matter).toMatchObject({ id: TERRA, title: 'gpt-5.6-terra', actions: ['replace', 'let-rest'] });
  expect(optionsOf(matter).agents.toSorted()).toEqual(['Mail reader', 'News reader']);
  expect(optionsOf(matter).others.map(({ id }) => id)).toEqual(['gpt-6.1-terra', 'gpt-6-terra', 'gpt-6-astra', 'gpt-5.6-luna']);
  expect(optionsOf(matter).suggested).toBe('gpt-6.1-terra');
});

it('gets another model in the same connection, with settings that one has, and Undo brings back the old ones', async () => {
  await terraIsGone();
  expect(await answer({ action: 'replace', value: 'gpt-4' })).toMatchObject({ outcome: 'refused', status: 409 });
  expect(await answer({ action: 'replace', value: 'gpt-6.1-terra' })).toMatchObject({ outcome: 'answered', changed: { ais: ['gpt-5.6-terra'] } });
  const now = await modelService.getModel('terra');
  expect(now).toMatchObject({ name: 'gpt-6.1-terra', displayName: 'gpt-6.1-terra', contextWindow: 475_000 });
  expect(now?.reasoningEffort).toBeUndefined();
  expect(await missing()).toEqual([]);

  expect(await answer({ action: 'put-back' })).toMatchObject({ outcome: 'answered' });
  expect(await modelService.getModel('terra')).toMatchObject({ name: 'gpt-5.6-terra', displayName: 'gpt-5.6-terra', contextWindow: 200_000, reasoningEffort: 'high' });
  expect(await missing()).toHaveLength(1);
});

it('keeps the name the person gave the connection, and what was changed since stays', async () => {
  await codex('terra', 'gpt-5.6-terra', { displayName: 'My writer' });
  await attempt('terra', 'error', GONE);
  await waitUntil(async () => (await missing()).length === 1);
  await answer({ action: 'replace', value: 'gpt-6.1-terra' });
  expect(await modelService.getModel('terra')).toMatchObject({ name: 'gpt-6.1-terra', displayName: 'My writer' });
  await modelService.changeModel('terra', { name: 'gpt-6-astra' });
  expect(await answer({ action: 'put-back' })).toMatchObject({ outcome: 'refused', status: 409 });
  expect(await modelService.getModel('terra')).toMatchObject({ name: 'gpt-6-astra' });
});

it('goes by itself once the AI answers or has another model, and rests when the person says so', async () => {
  await terraIsGone();
  await attempt('terra', 'completed');
  await waitUntil(async () => !(await missing()).length);
  await attempt('terra', 'error', GONE);
  await waitUntil(async () => (await missing()).length === 1);
  await modelService.changeModel('terra', { name: 'gpt-6-astra' });
  expect(await missing()).toEqual([]);
  await modelService.changeModel('terra', { name: 'gpt-5.6-terra' });
  expect(await answer({ action: 'let-rest' })).toMatchObject({ outcome: 'answered' });
  expect(await missing()).toEqual([]);
});

it('is found before an agent needs it: only what the plan does not list is asked, and only once', async () => {
  await codex('terra', 'gpt-5.6-terra');
  await codex('terra-2', 'gpt-5.6-terra');
  await codex('luna', 'gpt-5.6-luna');
  await codex('hidden', 'gpt-reserve');
  await codex('paid', 'gpt-4', { ApiKey: 'sk-test' });
  ask.mockImplementation(async ({ model }: { model: Model }) => { if (model.name === 'gpt-5.6-terra') throw GONE; return { completion: { choices: [] } }; });
  await lookForGoneModels();
  await lookForGoneModels();
  expect(ask.mock.calls.map(([{ model }]) => model.name).toSorted()).toEqual(['gpt-5.6-terra', 'gpt-reserve']);
  expect((await missing()).map(({ id }) => id).toSorted()).toEqual([TERRA, matterOfMissing({ kind: 'ai', id: 'terra-2' })]);
});

it('says nothing when the list cannot be read or the allowance is used up, and asks again later', async () => {
  await codex('terra', 'gpt-5.6-terra');
  jest.mocked(fetchCodexModels).mockRejectedValueOnce(new Error('no network')).mockResolvedValueOnce([]);
  await lookForGoneModels();
  await lookForGoneModels();
  expect(ask).not.toHaveBeenCalled();
  ask.mockRejectedValueOnce(Object.assign(new Error('Used up'), { code: 'usageLimitExceeded', status: 429 }));
  await lookForGoneModels();
  expect(await missing()).toEqual([]);
  await lookForGoneModels();
  expect(await missing()).toHaveLength(1);
});

it.each([
  ['Codex', 'gpt-5.6-terra', { code: 'modelNotFound', httpStatus: 404, message: GONE.message }, true],
  ['OpenAI', 'gpt-4', { code: 'model_not_found', httpStatus: 404, message: 'The model `gpt-4` does not exist or you do not have access to it.' }, true],
  ['Anthropic', 'claude-2', { httpStatus: 404, message: '404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-2"}}' }, true],
  ['Gemini', 'gemini-1', { httpStatus: 404, message: 'models/gemini-1 is not found for API version v1beta, or is not supported for generateContent.' }, true],
  ['OpenRouter', 'a/b', { httpStatus: 400, message: 'a/b is not a valid model ID' }, true],
  ['a model without tools', 'a/b', { httpStatus: 404, message: 'No endpoints found that support tool use. a/b' }, false],
  ['the rules of an account', 'a/b', { httpStatus: 404, message: 'No endpoints found matching your data policy. a/b' }, false],
  ['a wrong address', 'gpt-4', { httpStatus: 404, message: '404 page not found' }, false],
  ['a busy service', 'gpt-4', { httpStatus: 429, message: 'gpt-4 was not found in time' }, false],
])('knows from the answer of %s whether the model is gone', (_service, name, refused, isGone) => {
  expect(isModelGone(name, refused)).toBe(isGone);
});

it('is no such AI in a chat either, although Codex says "not supported"', () => {
  expect(isNoSuchAi({ code: 'modelNotFound', httpStatus: 404, message: GONE.message })).toBe(true);
});
