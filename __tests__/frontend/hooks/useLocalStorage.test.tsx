/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, renderHook, waitFor } from '@testing-library/react';
import { StorageKey, useLocalStorage } from '@/utils/storage';

const answer = (value: unknown) => ({ ok: true, json: async () => ({ value }) });
const originalFetch = global.fetch;

afterEach(() => { global.fetch = originalFetch; });

it('keeps what was chosen while the stored value was still on its way', async () => {
  let arrive: (response: unknown) => void = () => undefined;
  const stored = new Promise((resolve) => { arrive = resolve; });
  global.fetch = jest.fn((_url: string, init?: RequestInit) => (
    init?.method === 'POST' ? Promise.resolve(answer(null)) : stored
  )) as unknown as typeof fetch;

  const { result } = renderHook(() => useLocalStorage<string | null>(StorageKey.CURRENT_CONVERSATION_ID, null));
  await act(async () => { result.current[1]('chat-from-the-link'); });
  await act(async () => { arrive(answer(null)); });

  await waitFor(() => expect(result.current[2]).toBe(false));
  expect(result.current[0]).toBe('chat-from-the-link');
});

it('shows the stored value when nothing was chosen', async () => {
  global.fetch = jest.fn(async () => answer('last-chat')) as unknown as typeof fetch;
  const { result } = renderHook(() => useLocalStorage<string | null>(StorageKey.CURRENT_CONVERSATION_ID, null));
  await waitFor(() => expect(result.current[0]).toBe('last-chat'));
});
