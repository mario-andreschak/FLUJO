/**
 * "Anna is editing" leases in the browser (#575). With multi-user mode off
 * an open editor makes no edit-lock or history request at all.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { isMultiUserMode, resetMultiUserModeCache, signedInPerson } from '@/frontend/services/sharedItems';

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const previousFetch = global.fetch;
let fetchMock: jest.Mock;
const urls = () => fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${String(url)}`);

beforeEach(() => {
  resetMultiUserModeCache();
  fetchMock = jest.fn();
  global.fetch = fetchMock;
});
afterEach(() => {
  global.fetch = previousFetch;
});

it('asks nothing beyond the mode while multi-user mode is off', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ mode: 'off', user: null }));
  const { result, unmount } = renderHook(() => useEditLease('model', 'm1', true));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  // The hook acts on the same cached answer first, so it has made any lease request by now.
  await expect(isMultiUserMode()).resolves.toBe(false);
  unmount();
  expect(result.current.enabled).toBe(false);
  expect(urls()).toEqual(['GET /api/accounts/session']);
  expect(urls().some(url => url.includes('/api/edit-locks') || url.includes('/api/history'))).toBe(false);
});

it('asks once who is signed in, however many parts of the page need it at the same time, and again when nobody could say', async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({}, 503));
  await expect(Promise.all([signedInPerson(), isMultiUserMode()])).rejects.toThrow('503');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockResolvedValue(jsonResponse({ mode: 'on', user: { id: 'u_anna' } }));
  await expect(Promise.all([signedInPerson(), signedInPerson(), isMultiUserMode()])).resolves.toEqual(['u_anna', 'u_anna', true]);
  await expect(isMultiUserMode()).resolves.toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('asks for no lease for a person who may only look, and for one as soon as they may change it', async () => {
  const everything = { name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [] };
  knownWorkspaces.set([{ ...everything, may: ['read'] }]);
  fetchMock.mockImplementation(async (url: string) => jsonResponse(url === '/api/accounts/session'
    ? { mode: 'on', user: { id: 'u_vera' } } : { enabled: true, revision: 'habc', others: [], renewInMs: 20_000 }));
  renderHook(() => useEditLease('model', 'm1', true));
  await isMultiUserMode();
  expect(urls().some(url => url.includes('/api/edit-locks'))).toBe(false);
  act(() => knownWorkspaces.set([everything]));
  await waitFor(() => expect(urls()).toContain('POST /api/edit-locks'));
});

it('opens a lease, shows who else is editing, and lets go on close', async () => {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/accounts/session') return jsonResponse({ mode: 'on', user: { id: 'u_anna' } });
    if (url === '/api/edit-locks' && init?.method === 'POST') {
      return jsonResponse({ enabled: true, others: [{ name: 'Ben', since: 1 }], renewInMs: 20_000 });
    }
    return jsonResponse({ enabled: true, released: true });
  });
  const { result, unmount } = renderHook(() => useEditLease('model', 'm1', true));
  await waitFor(() => expect(result.current.enabled).toBe(true));
  expect(result.current.others).toEqual([{ name: 'Ben', since: 1 }]);
  expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toEqual({ kind: 'model', id: 'm1' });

  unmount();
  expect(urls()).toContain('DELETE /api/edit-locks?kind=model&id=m1');
});

it('shows nothing for a viewer, who may not take a lease', async () => {
  fetchMock.mockImplementation(async (url: string) => (url === '/api/accounts/session'
    ? jsonResponse({ mode: 'on', user: { id: 'u_cleo' } })
    : jsonResponse({ code: 'TEAM_VIEW_ONLY' }, 403)));
  const { result, unmount } = renderHook(() => useEditLease('flow', 'f1', true));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  unmount();
  expect(result.current).toEqual({ enabled: false, others: [] });
  expect(urls().some(url => url.startsWith('DELETE'))).toBe(false);
});

it('stays quiet for an item that is not open', () => {
  const { result } = renderHook(() => useEditLease('flow', null, true));
  expect(result.current.enabled).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});
