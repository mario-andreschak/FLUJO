import { startScript } from '@/frontend/utils/startScript';
import { answerOf } from '../../helpers/browserParts';

let isBack: boolean;
let questions: number;

const lose = () => document.head.appendChild(document.createElement('script')).dispatchEvent(new Event('error'));

beforeAll(() => {
  window.fetch = jest.fn(async (_address: string, options?: RequestInit) => {
    if (options?.method !== 'HEAD') return answerOf({});
    questions += 1;
    if (!isBack) throw new TypeError('Failed to fetch');
    return answerOf('');
  }) as unknown as typeof fetch;
  window.eval(startScript(true));
});

beforeEach(() => {
  jest.useFakeTimers();
  isBack = false;
  questions = 0;
});
afterEach(() => jest.useRealTimers());

it('opens the page again when one of its scripts did not arrive, once FLUJO answers', async () => {
  const reloads = jest.spyOn(console, 'error').mockImplementation(() => {});
  document.body.innerHTML = '<span data-opening>…</span>';
  lose();
  lose();
  await jest.advanceTimersByTimeAsync(10_000);
  expect(questions).toBe(3);
  expect(reloads).not.toHaveBeenCalled();
  isBack = true;
  await jest.advanceTimersByTimeAsync(3_000);
  expect(reloads).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('navigation') }));
});

it('leaves a page alone that is up', async () => {
  document.body.innerHTML = '<main></main>';
  lose();
  await jest.advanceTimersByTimeAsync(10_000);
  expect(questions).toBe(0);
});
