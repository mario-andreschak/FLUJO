/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, renderHook } from '@testing-library/react';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(0); });
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

it('shows a value at once and saves only the last one after a pause in typing', async () => {
  const save = jest.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() => useSavedValue<string>('typing', 'old', save));
  act(() => result.current.change('n'));
  await pass(300);
  act(() => result.current.change('new'));
  expect(result.current.value).toBe('new');
  await pass(700);
  expect(save.mock.calls).toEqual([['new']]);
});

it('saves what is still open when the page is left', async () => {
  const save = jest.fn().mockResolvedValue(undefined);
  const { result, unmount } = renderHook(() => useSavedValue<string>('leaving', 'old', save));
  act(() => result.current.change('new'));
  unmount();
  await settle();
  expect(save).toHaveBeenCalledWith('new');
});

it('stores a later value after the earlier one, so the newest wins', async () => {
  const finished: string[] = [];
  const save = jest.fn((value: string) => new Promise<void>((resolve) => {
    setTimeout(() => { finished.push(value); resolve(); }, value === 'first' ? 1_000 : 10);
  }));
  const { result } = renderHook(() => useSavedValue<string>('order', 'old', save));
  act(() => { result.current.change('first'); result.current.flush(); });
  await settle();
  act(() => { result.current.change('second'); result.current.flush(); });
  await pass(1_100);
  expect(finished).toEqual(['first', 'second']);
});

it('keeps the text and tries again when FLUJO did not answer, but not when the value was refused', async () => {
  const save = jest.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(undefined);
  const { result, rerender } = renderHook(({ call }) => useSavedValue<string>('again', 'old', call), { initialProps: { call: save } });
  act(() => { result.current.change('new'); result.current.flush(); });
  await settle();
  expect(result.current).toMatchObject({ value: 'new', failure: expect.any(TypeError) });
  await pass(5_100);
  expect(save).toHaveBeenCalledTimes(2);
  expect(result.current.failure).toBeNull();

  const refuse = jest.fn().mockRejectedValue(Object.assign(new Error('no'), { status: 400 }));
  rerender({ call: refuse });
  act(() => { result.current.change('bad'); result.current.flush(); });
  await settle();
  await pass(20_000);
  expect(refuse).toHaveBeenCalledTimes(1);
  expect(result.current.value).toBe('bad');
  refuse.mockResolvedValue(undefined);
  act(() => result.current.flush());
  await settle();
  expect(result.current.failure).toBeNull();
});

it('reads what somebody else changed and saves again', async () => {
  const save = jest.fn()
    .mockRejectedValueOnce(Object.assign(new Error('changed'), { status: 409, code: 'PERSONA_CHANGED' }))
    .mockResolvedValue(undefined);
  const { result } = renderHook(() => useSavedValue<string>('changed', 'old', save));
  act(() => { result.current.change('new'); result.current.flush(); });
  await pass(5_100);
  expect(save).toHaveBeenCalledTimes(2);
  expect(result.current.failure).toBeNull();
});

it('keeps what could not be saved while its field is not on the page, and warns before the window is closed', async () => {
  const mayLeave = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return !event.defaultPrevented;
  };
  const save = jest.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(undefined);
  const open = () => renderHook(() => useSavedValue<string>('kept', 'old', save));
  const first = open();
  act(() => first.result.current.change('typed'));
  first.unmount();
  await settle();
  expect(mayLeave()).toBe(false);
  expect(open().result.current.value).toBe('typed');
  await pass(5_100);
  expect(save.mock.calls).toEqual([['typed'], ['typed']]);
  expect(mayLeave()).toBe(true);
});

it('does not save a value that is not ready', async () => {
  const save = jest.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() => useSavedValue<string>('ready', 'old', save, (value) => value !== ''));
  act(() => { result.current.change(''); result.current.flush(); });
  await pass(1_000);
  expect(save).not.toHaveBeenCalled();
});
