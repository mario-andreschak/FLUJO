import { act, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { useSteadyWhilePressed } from '@/frontend/hooks/useSteadyWhilePressed';

it('shows what arrives during a press only after its click', async () => {
  const { result, rerender } = renderHook(({ value }) => useSteadyWhilePressed(value), { initialProps: { value: 'before' } });
  rerender({ value: 'loaded' });
  expect(result.current).toBe('loaded');

  fireEvent.pointerDown(document.body);
  rerender({ value: 'arrived' });
  expect(result.current).toBe('loaded');

  let duringTheClick = '';
  document.body.addEventListener('click', () => { duringTheClick = result.current; }, { once: true });
  act(() => {
    fireEvent.pointerUp(document.body);
    fireEvent.click(document.body);
  });
  expect(duringTheClick).toBe('loaded');
  await waitFor(() => expect(result.current).toBe('arrived'));
});

it.each(['pointercancel', 'blur'])('never waits for a press that ended without a release (%s)', async (type) => {
  const { result, rerender } = renderHook(({ value }) => useSteadyWhilePressed(value), { initialProps: { value: 1 } });
  fireEvent.pointerDown(document.body);
  rerender({ value: 2 });
  expect(result.current).toBe(1);
  fireEvent(window, new Event(type));
  await waitFor(() => expect(result.current).toBe(2));
});
