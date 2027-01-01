import { answerAsAsked } from '@/backend/services/model/answerAsAsked';
import type { Model } from '@/shared/types/model';

const HOUR_MS = 60 * 60_000;
const model = { id: 'own', name: 'own-1', provider: 'openai', baseUrl: 'http://own.example/v1', ApiKey: '', reasoningEffortOptions: ['low', 'high'] } as Model;

beforeEach(() => { jest.useFakeTimers({ now: new Date('2027-01-02T10:00:00Z') }); });
afterEach(() => { jest.useRealTimers(); });

it('asks an AI for an effort it refused again after an hour', async () => {
  const askedFor: Array<string | undefined> = [];
  const ask = async ({ model: asked }: { model: Model }) => {
    askedFor.push(asked.reasoningEffort);
    if (asked.reasoningEffort === 'high') throw Object.assign(new Error('This AI does not take the value high.'), { status: 400 });
    return 'Done.';
  };
  const heard = () => answerAsAsked(model, { effort: 'high' }, ask, () => true);

  await expect(heard()).resolves.toBe('Done.');
  await expect(heard()).resolves.toBe('Done.');
  expect(askedFor).toEqual(['high', undefined, undefined]);

  jest.advanceTimersByTime(HOUR_MS);
  await expect(heard()).resolves.toBe('Done.');
  expect(askedFor).toEqual(['high', undefined, undefined, 'high', undefined]);
});
