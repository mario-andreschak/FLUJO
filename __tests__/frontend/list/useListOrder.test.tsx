/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, renderHook, waitFor } from '@testing-library/react';
import { useListOrder } from '@/frontend/components/shared/list/useListOrder';
import { request } from '@/frontend/utils/request';
import type { ListOrder } from '@/shared/types/listOrder';

jest.mock('@/frontend/utils/request', () => ({ ...jest.requireActual('@/frontend/utils/request'), request: jest.fn() }));
jest.mock('@/frontend/hooks/useUpToDate', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return { useUpToDate: (_topics: unknown, read: () => unknown) => useEffect(() => { void read(); }, [read]) };
});

let saved: ListOrder;
beforeEach(() => {
  saved = { order: [] };
  jest.mocked(request).mockImplementation(async (_address, method, body) => {
    if (method === 'PUT') {
      const { order, folders } = body as ListOrder;
      saved = { order, folders };
    }
    return { machines: saved };
  });
});

async function listOf(...ids: string[]) {
  const { result } = renderHook(() => useListOrder('machines'));
  await waitFor(() => expect(result.current.isRead).toBe(true));
  const now = () => ids.toSorted((one, other) => result.current.rankOf(one) - result.current.rankOf(other) || ids.indexOf(one) - ids.indexOf(other));
  return {
    now: () => now().join(''),
    folderOf: (id: string) => result.current.folderOf(id),
    move: (id: string, near: string | undefined, folder?: string) => {
      let undo = () => {};
      act(() => { undo = result.current.move(now(), { ids: [id], folder, ...(near ? { near: { id: near, side: 'below' } } : {}) }, true); });
      return () => act(undo);
    },
  };
}

it('takes back one move and leaves a later one with its folder', async () => {
  const list = await listOf('a', 'b', 'c', 'd');
  const undoFirst = list.move('a', 'd', 'Work');
  const undoSecond = list.move('b', 'd', 'Home');
  expect(list.now()).toBe('cdba');
  undoFirst();
  expect(list.now()).toBe('acdb');
  expect([list.folderOf('a'), list.folderOf('b')]).toEqual(['', 'Home']);
  undoSecond();
  expect(list.now()).toBe('abcd');
  expect(list.folderOf('b')).toBe('');
});

it('takes back a folder without moving what was moved since', async () => {
  const list = await listOf('a', 'b', 'c');
  const undoFolder = list.move('a', undefined, 'Work');
  list.move('a', 'c');
  undoFolder();
  expect(list.now()).toBe('bca');
  expect(list.folderOf('a')).toBe('');
});

it('has no order of its own again after the only move was taken back', async () => {
  const list = await listOf('a', 'b');
  const undo = list.move('a', 'b');
  undo();
  await waitFor(() => expect(saved.order).toEqual([]));
});
