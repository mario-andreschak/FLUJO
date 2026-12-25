import { act, renderHook } from '@testing-library/react';
import { useReading } from '@/frontend/hooks/useReading';
import { ENCRYPTION_UNLOCKED_EVENT } from '@/frontend/utils/encryptionLock';
import { RequestError } from '@/frontend/utils/request';
import { installChangeStream } from '../../helpers/changeStream';

const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  jest.useFakeTimers();
  installChangeStream();
});
afterEach(() => { jest.useRealTimers(); });

it('shows a setting at once after the password, and then asks no more', async () => {
  const read = jest.fn<Promise<{ on: boolean }>, [string]>().mockRejectedValue(new RequestError('encryption_locked', 423));
  const { result } = renderHook(() => useReading('/api/setting', read));
  await passTime(10 * 60_000);
  expect(result.current.value).toBeUndefined();

  read.mockResolvedValue({ on: true });
  window.dispatchEvent(new CustomEvent(ENCRYPTION_UNLOCKED_EVENT));
  await passTime(100);
  expect(result.current).toMatchObject({ value: { on: true }, failure: undefined });
  const asked = read.mock.calls.length;
  await passTime(60 * 60_000);
  expect(read).toHaveBeenCalledTimes(asked);
});

it('does not ask again when FLUJO said no', async () => {
  const read = jest.fn<Promise<{ on: boolean }>, [string]>().mockRejectedValue(new RequestError('No access', 403));
  const { result } = renderHook(() => useReading('/api/setting', read));
  await passTime(60 * 60_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.current.failure).toMatchObject({ status: 403 });
});

it('shows nothing of what is not asked for any more, also when that answer comes late', async () => {
  const answers = new Map<string, (answer: { of: string }) => void>();
  const read = (address: string) => new Promise<{ of: string }>(resolve => { answers.set(address, resolve); });
  const { result, rerender } = renderHook(({ address }) => useReading(address, read), { initialProps: { address: 'first' as string | null } });
  await passTime(0);
  await act(async () => answers.get('first')!({ of: 'first' }));
  expect(result.current.value).toEqual({ of: 'first' });

  rerender({ address: 'second' });
  expect(result.current.value).toBeUndefined();
  await passTime(0);
  rerender({ address: 'third' });
  await passTime(0);
  await act(async () => answers.get('third')!({ of: 'third' }));
  await act(async () => answers.get('second')!({ of: 'second' }));
  expect(result.current.value).toEqual({ of: 'third' });

  rerender({ address: null });
  expect(result.current.value).toBeUndefined();
});

it('says while it is read again, keeps what it has, and goes on by itself when that does not work', async () => {
  const read = jest.fn<Promise<{ on: boolean }>, [string]>().mockResolvedValue({ on: false });
  const { result } = renderHook(() => useReading('/api/setting', read));
  await passTime(0);
  expect(result.current).toMatchObject({ value: { on: false }, isReadingAgain: false });

  let answer!: (answer: { on: boolean }) => void;
  read.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  act(() => { void result.current.readAgain(); });
  expect(result.current).toMatchObject({ value: { on: false }, isReadingAgain: true });
  await act(async () => answer({ on: true }));
  expect(result.current).toMatchObject({ value: { on: true }, isReadingAgain: false });

  read.mockRejectedValueOnce(new Error('Failed to fetch')).mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue({ on: false });
  await act(() => result.current.readAgain());
  expect(result.current).toMatchObject({ value: { on: true }, isReadingAgain: false });
  await passTime(10_000);
  expect(result.current).toMatchObject({ value: { on: false }, failure: undefined });
});

it('asks again for what was asked before the connection broke, and then only shows the newer answer', async () => {
  const stream = installChangeStream();
  const answers: Array<(answer: { of: string }) => void> = [];
  const read = jest.fn(() => new Promise<{ of: string }>((resolve) => { answers.push(resolve); }));
  const { result } = renderHook(() => useReading('/api/setting', read));
  await passTime(0);
  stream.open()[0].hello();
  await passTime(1_000);
  expect(read).toHaveBeenCalledTimes(1);

  stream.open()[0].onerror?.();
  await passTime(5_000);
  stream.open()[0].hello();
  await passTime(0);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => answers[1]({ of: 'the new connection' }));
  await act(async () => answers[0]({ of: 'the broken one' }));
  expect(result.current.value).toEqual({ of: 'the new connection' });
  await passTime(60_000);
  expect(read).toHaveBeenCalledTimes(2);
});
