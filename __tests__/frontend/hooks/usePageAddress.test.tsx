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

it('keeps fragment parameters on exchange until cleared, and never adds an equals sign to a plain anchor', () => {
  window.history.replaceState(null, '', '/mcp?server=old&tool=find#args=%7B%22q%22%3A1%7D');
  const { result: { current: mcpAddress } } = renderHook(() => usePageAddress('/mcp'));
  mcpAddress.exchange({ server: 'new' });
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/mcp?server=new&tool=find#args=%7B%22q%22%3A1%7D');
  mcpAddress.exchange({ tool: null, args: null });
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/mcp?server=new');

  window.history.replaceState(null, '', '/fleet#overview');
  const { result: { current: fleetAddress } } = renderHook(() => usePageAddress('/fleet'));
  fleetAddress.replace({ view: 'map' });
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/fleet?view=map');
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
