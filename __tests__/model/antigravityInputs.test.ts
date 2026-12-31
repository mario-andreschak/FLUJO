import { withPicturesThroughAntigravity } from '@/backend/services/model/storedModels';
import type { Model } from '@/shared/types/model';

const saved = (id: string, name: string, more: Partial<Model> = {}): Model => ({
  id, name, provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '', baseUrl: '',
  inputModalities: ['text'], visionInputCapability: 'unsupported', ...more,
});

it('an AI saved as one that reads only text sees pictures now, apart from GPT-OSS and other services', () => {
  const other = saved('other', 'gpt-4', { provider: 'openai', adapter: 'openai' });
  const { models, healed } = withPicturesThroughAntigravity([
    saved('carbon', 'gemini-carbon'), saved('imported', 'gemini-neon', { inputModalities: undefined, visionInputCapability: undefined }),
    saved('oss', 'gpt-oss-120b'), other,
  ]);
  expect(healed).toBe(2);
  expect(models.map(({ id, inputModalities, visionInputCapability }) => [id, inputModalities, visionInputCapability])).toEqual([
    ['carbon', ['text', 'image'], 'supported'], ['imported', ['text', 'image'], 'supported'],
    ['oss', ['text'], 'unsupported'], ['other', ['text'], 'unsupported'],
  ]);
  expect(models[3]).toBe(other);
  expect(withPicturesThroughAntigravity(models)).toEqual({ models, healed: 0 });
});

it('saving or renaming an Antigravity model immediately returns picture abilities matching its model name', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const { promises: fs } = await import('node:fs');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-agy-save-'));
  const previous = process.env.FLUJO_DATA_DIR;
  process.env.FLUJO_DATA_DIR = temp;
  try {
    const { modelService } = await import('@/backend/services/model');
    const added = await modelService.addModel({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'gemini-4-carbon',
      provider: 'antigravity-cli',
      adapter: 'antigravity-cli',
      ApiKey: '',
      baseUrl: '',
    });
    expect(added.success).toBe(true);
    expect(added.model).toMatchObject({ inputModalities: ['text', 'image'], visionInputCapability: 'supported' });

    const changed = await modelService.changeModel(added.model!.id, { name: 'gpt-oss-120b' });
    expect(changed.success).toBe(true);
    expect(changed.model).toMatchObject({ name: 'gpt-oss-120b', inputModalities: ['text'], visionInputCapability: 'unsupported' });
  } finally {
    if (previous === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previous;
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
