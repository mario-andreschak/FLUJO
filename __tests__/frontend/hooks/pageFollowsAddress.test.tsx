/** A page shows what its address says at once, also while Next has not followed it yet. */
import { act, renderHook } from '@testing-library/react';
import { usePageAddress } from '@/frontend/hooks/usePageAddress';
import { useUsageAddress, USAGE_PAGE } from '@/frontend/components/usage/useUsageAddress';

const asNextKnowsIt = new URLSearchParams();
jest.mock('next/navigation', () => ({ useSearchParams: () => asNextKnowsIt }));

it('opens, exchanges and closes with the click', async () => {
  window.history.replaceState(null, '', '/models');
  const { result } = renderHook(() => usePageAddress('/models'));
  act(() => result.current.open({ edit: 'claude' }));
  expect(result.current.params.get('edit')).toBe('claude');
  act(() => result.current.exchange({ edit: 'gpt' }));
  expect(result.current.params.get('edit')).toBe('gpt');
  await act(async () => {
    const isBack = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
    result.current.close({ edit: null });
    await isBack;
  });
  expect(result.current.params.get('edit')).toBeNull();
});

it('filters the usage with the click', () => {
  window.history.replaceState(null, '', USAGE_PAGE);
  const { result } = renderHook(() => useUsageAddress(USAGE_PAGE));
  act(() => result.current.change({ by: 'agents' }));
  expect(result.current.params.get('by')).toBe('agents');
});

it('leaves a page as it was while the person goes to another one', () => {
  window.history.replaceState(null, '', '/models');
  const { result, rerender } = renderHook(() => usePageAddress('/models'));
  window.history.pushState(null, '', '/chat?edit=other');
  rerender();
  expect(result.current.params.get('edit')).toBeNull();
});
