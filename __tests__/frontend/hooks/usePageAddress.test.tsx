/** What a page has open stands in its address, and only as long as the person is on that page. */
import { renderHook } from '@testing-library/react';
import { usePageAddress } from '@/frontend/hooks/usePageAddress';

jest.mock('next/navigation', () => jest.requireActual('../navigationOfTheWindow').navigationOfTheWindow());

const where = () => ({ address: window.location.pathname + window.location.search, state: window.history.state, steps: window.history.length });

it('is changed by an answer that comes while the page is open', () => {
  window.history.replaceState(null, '', '/fleet?view=map');
  const { result: { current: address } } = renderHook(() => usePageAddress('/fleet'));
  const { steps } = where();
  address.open({ team: 'team-1' });
  expect(where()).toMatchObject({ address: '/fleet?view=map&team=team-1', steps: steps + 1 });
  address.exchange({ team: null, machine: 'm_home' });
  expect(where()).toMatchObject({ address: '/fleet?view=map&machine=m_home', steps: steps + 1 });
});

it.each(['goTo', 'open', 'exchange', 'replace', 'close'] as const)('stays as it is when %s comes after the person went to another page', (name) => {
  window.history.replaceState(null, '', '/fleet');
  const { result: { current: address } } = renderHook(() => usePageAddress('/fleet'));
  window.history.pushState({ flujoOpenedHere: true }, '', '/chat?conversation=conv-1');
  const back = jest.spyOn(window.history, 'back');
  const before = where();
  address[name]({ team: 'team-1' });
  expect(where()).toEqual(before);
  expect(back).not.toHaveBeenCalled();
  back.mockRestore();
});
