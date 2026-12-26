import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { KnownAnswers, useReading } from '@/frontend/hooks/useReading';
import { installChangeStream } from '../../helpers/changeStream';

beforeEach(() => { installChangeStream(); });

it('keeps each answer for the address it came from, also while the next one is on its way', async () => {
  const known = new Map<string, unknown>();
  const wrapper = ({ children }: { children: ReactNode }) => <KnownAnswers.Provider value={known}>{children}</KnownAnswers.Provider>;
  const read = jest.fn((address: string) => address === '/all' ? Promise.resolve({ of: address }) : new Promise<{ of: string }>(() => undefined));
  const { result, rerender } = renderHook(({ address }) => useReading(address, read), { wrapper, initialProps: { address: '/all' } });
  await act(async () => { await Promise.resolve(); });
  expect(result.current.value).toEqual({ of: '/all' });

  rerender({ address: '/found' });
  await act(async () => { await Promise.resolve(); });
  expect(read).toHaveBeenCalledWith('/found');
  expect([...known]).toEqual([['/all', { of: '/all' }]]);
});
