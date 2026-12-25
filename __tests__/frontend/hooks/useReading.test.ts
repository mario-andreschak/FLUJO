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
