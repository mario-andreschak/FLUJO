/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, renderHook } from '@testing-library/react';
import { useChoosing } from '@/frontend/chat/list/useChoosing';

test('changing the shown list clears chats chosen from the old list', async () => {
  const { result, rerender } = renderHook(
    ({ list, known }: { list: string; known: string[] }) => useChoosing(list, known, known),
    { initialProps: { list: 'all chats', known: ['visible'] } },
  );

  await act(() => result.current.chooseAll(async () => ['visible', 'not-loaded']));
  expect([...result.current.chosen]).toEqual(['visible', 'not-loaded']);

  rerender({ list: 'search: found', known: ['found'] });

  expect([...result.current.chosen]).toEqual([]);
  expect(result.current.isChoosing).toBe(false);
});
