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
