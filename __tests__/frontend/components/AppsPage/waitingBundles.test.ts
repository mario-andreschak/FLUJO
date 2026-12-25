import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useWaitingBundles } from '@/frontend/components/mcp/page/useWaitingBundles';
import { waitingBundles } from '@/frontend/services/mcp/waitingBundles';
import { standInLocks } from '../../../helpers/windowLocks';

jest.mock('@/frontend/services/sharedItems', () => ({ signedInPerson: async () => undefined }));

const { fetch, structuredClone } = globalThis;
beforeEach(() => {
  standInLocks();
  // The stand-in for the database of the browser cannot copy the File of jsdom.
  Object.assign(globalThis, { fetch: jest.fn(async () => ({})), structuredClone: (value: unknown) => value });
});
afterEach(() => Object.assign(globalThis, { fetch, structuredClone }));

it('has the bundles somebody chose again after a reload, until they are added or closed', async () => {
  const page = renderHook(() => useWaitingBundles());
  act(() => page.result.current.addBundles([new File(['one'], 'one.mcpb'), new File(['two'], 'two.mcpb')]));
  const { id } = page.result.current.bundle;
  await waitFor(async () => expect(await waitingBundles()).toHaveLength(2));
  page.unmount();

  const reloaded = renderHook(() => useWaitingBundles());
  await waitFor(() => expect(reloaded.result.current.bundle?.id).toBeDefined());
  const [first, second] = await waitingBundles();
  expect(reloaded.result.current.bundle).toEqual(first);
  expect([first, second].map(bundle => bundle.id)).toContain(id);
  act(() => reloaded.result.current.forgetBundle(first));
  expect(reloaded.result.current.bundle).toEqual(second);
  expect(globalThis.fetch).toHaveBeenCalledWith(`/api/uploads/${first.id}`, { method: 'DELETE' });
  await waitFor(async () => expect(await waitingBundles()).toEqual([second]));
  act(() => reloaded.result.current.forgetBundle(second));
  await waitFor(async () => expect(await waitingBundles()).toEqual([]));
});

it('leaves a bundle to the window that works with it, and takes it over when that window is closed', async () => {
  const first = renderHook(() => useWaitingBundles());
  act(() => first.result.current.addBundles([new File(['one'], 'one.mcpb'), new File(['two'], 'two.mcpb')]));
  await waitFor(async () => expect(await waitingBundles()).toHaveLength(2));
  const requests = jest.spyOn(navigator.locks, 'request');
  const shown = new Set<string | undefined>();
  renderHook(() => { shown.add(useWaitingBundles().bundle?.id); });
  await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
  const one = first.result.current.bundle;
  act(() => first.result.current.forgetBundle(one));
  await waitFor(async () => expect(await waitingBundles()).toHaveLength(1));

  const two = first.result.current.bundle;
  first.unmount();
  await waitFor(() => expect([...shown]).toEqual([undefined, two.id]));
});
