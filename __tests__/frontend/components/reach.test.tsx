/** The page says within five seconds that FLUJO cannot be reached, and goes on by itself when it answers again. */
import { act, render, screen } from '@testing-library/react';
import NotReachedNotice from '@/frontend/components/NotReachedNotice';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { useServerNow } from '@/frontend/services/serverClock';
import { onCameBack } from '@/frontend/services/changes';
import { outdatedPage } from '@/frontend/services/pageBuild';
import { installChangeStream } from '../../helpers/changeStream';

const SIGN_OF_LIFE_MS = 2_000;
const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const lost = () => screen.queryByText(/FLUJO cannot be reached right now/);

let stream: ReturnType<typeof installChangeStream>;
let answer: () => Promise<Partial<Response>>;
const read = jest.fn();

const works = async () => ({ ok: true });
const isGone = async () => { throw new TypeError('Failed to fetch'); };
/** Neither yes nor no, as in a radio hole. */
const isSilent = () => new Promise<never>(() => undefined);

function Page() {
  useUpToDate(['chats'], read);
  const now = useServerNow(1_000);
  return <><NotReachedNotice /><time>{now}</time></>;
}

async function openPage(): Promise<void> {
  render(<Page />);
  await act(async () => undefined);
  await act(async () => { stream.open()[0].hello({}, SIGN_OF_LIFE_MS); });
}

async function signsOfLife(ms: number): Promise<void> {
  for (let passed = 0; passed < ms; passed += SIGN_OF_LIFE_MS) {
    await passTime(SIGN_OF_LIFE_MS);
    await act(async () => { stream.open()[0].ping(); });
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const end = new AbortController();
    setTimeout(() => end.abort(new DOMException('late', 'TimeoutError')), ms);
    return end.signal;
  });
  answer = works;
  read.mockClear();
  global.fetch = jest.fn((_address, options?: RequestInit) => new Promise((resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(options.signal?.reason));
    answer().then((response) => resolve(response as Response), reject);
  }));
  stream = installChangeStream();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('asks nothing and says nothing while signs of life come', async () => {
  await openPage();
  await signsOfLife(60_000);
  expect(global.fetch).not.toHaveBeenCalled();
  expect(lost()).toBeNull();
});

it('says it at once when the connection breaks, and goes on without a long pause', async () => {
  const cameBack = jest.fn();
  const stop = onCameBack(cameBack);
  await openPage();
  answer = isGone;
  await act(async () => { stream.open()[0].onerror?.(); });
  expect(lost()).toBeInTheDocument();
  for (let minute = 0; minute < 10; minute += 1) {
    await passTime(60_000);
    await act(async () => { stream.open()[0]?.onerror?.(); });
  }
  expect(lost()).toBeInTheDocument();
  answer = works;
  read.mockClear();
  await passTime(3_000);
  expect(lost()).toBeNull();
  expect(stream.open()).toHaveLength(1);
  expect(cameBack).toHaveBeenCalled();
  stop();
});

it('says it within five seconds when everything just falls silent', async () => {
  await openPage();
  await signsOfLife(4_000);
  answer = isSilent;
  await passTime(5_000);
  expect(lost()).toBeInTheDocument();
  answer = works;
  await passTime(5_000);
  expect(lost()).toBeNull();
});

it('lets no clock and no sign of work go on while nobody knows what FLUJO does', async () => {
  const clock = () => Number(document.querySelector('time')!.textContent);
  const signs = () => document.documentElement.style.getPropertyValue('--signs-of-work');
  await openPage();
  answer = isGone;
  await act(async () => { stream.open()[0].onerror?.(); });
  const stoodAt = clock();
  await passTime(60_000);
  expect(clock()).toBe(stoodAt);
  expect(signs()).toBe('paused');
  answer = works;
  await passTime(5_000);
  expect(clock()).toBeGreaterThan(stoodAt + 60_000);
  expect(signs()).toBe('');
});

it('opens a new connection when only this one is dead, and does not say that FLUJO is gone', async () => {
  await openPage();
  const [dead] = stream.open();
  await passTime(5_000);
  expect(lost()).toBeNull();
  expect(dead.closed).toBe(true);
  expect(stream.open()).toHaveLength(1);
});

it('does not believe the browser that the computer is offline when FLUJO runs on it', async () => {
  await openPage();
  await act(async () => { window.dispatchEvent(new Event('offline')); });
  expect(lost()).toBeNull();
  answer = isGone;
  await act(async () => { window.dispatchEvent(new Event('offline')); });
  expect(lost()).toBeInTheDocument();
  await act(async () => { stream.open()[0].ping(); });
  expect(lost()).toBeNull();
});

it('goes to the new address as soon as FLUJO answers there, unless the page came another way', async () => {
  const load = jest.spyOn(outdatedPage, 'load').mockImplementation(() => undefined);
  await openPage();
  await act(async () => { stream.open()[0].moves('8443', '4300'); });
  answer = isGone;
  await act(async () => { stream.open()[0].onerror?.(); });
  await passTime(10_000);
  expect(jest.mocked(global.fetch).mock.calls.map(([address]) => String(address))).not.toContain('http://localhost:4300/icons/message-96.png');

  answer = works;
  await passTime(5_000);
  await act(async () => { stream.open()[0].hello({}, SIGN_OF_LIFE_MS); stream.open()[0].moves('80', '4300'); });
  answer = isGone;
  await act(async () => { stream.open()[0].onerror?.(); });
  await passTime(10_000);
  expect(load).not.toHaveBeenCalled();
  answer = async () => ({ ok: false, type: 'opaque' });
  await passTime(5_000);
  expect(global.fetch).toHaveBeenCalledWith(new URL('http://localhost:4300/icons/message-96.png'), expect.objectContaining({ mode: 'no-cors' }));
  expect(load).toHaveBeenCalled();
});
